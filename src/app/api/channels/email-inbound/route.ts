import { NextRequest, NextResponse } from "next/server";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { credentials } from "@/db/schema";
import { channels, messages, teams } from "@/db/schema";
import { decryptSecret } from "@/lib/credentials";
import { enqueueJob } from "@/lib/work-queue";
import { parseSignedJsonObject, readSignedBody } from "@/lib/channels/signed-body";

export const dynamic = "force-dynamic";

/**
 * Spec 53 — email ingress via a normalized inbound webhook (the shape SendGrid Inbound Parse,
 * Mailgun routes and Postmark inbound all post): from, subject, text, and a signature header the
 * provider computed with the shared secret. The shared secret is the channel's own inbound token;
 * the sender allow-list is the vault credential's `allowedSenders` (the Hermes bar: sender
 * authorization + authentication, by default). The email becomes the same durable trigger_brief
 * job the other doors use, idempotent on the provider's Message-ID when supplied. Without that
 * identifier, each delivery is distinct; the message and durable job still commit together.
 */
function verify(secret: string, raw: Uint8Array, header: string | null): boolean {
  if (!secret || !header) return false;
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from("sha256=" + expected);
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}

function unverified() {
  return NextResponse.json({ error: "The signature did not verify." }, { status: 401, headers: { "Cache-Control": "no-store" } });
}

function unavailable() {
  return NextResponse.json({ error: "Email ingress is temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const body = await readSignedBody(request);
  if (!body.ok) return NextResponse.json({ error: body.status === 413 ? "The signed webhook body exceeds 1 MiB." : "The body is not valid JSON." }, { status: body.status });
  const payload = parseSignedJsonObject(body.bytes);
  // The normalized adapter identifies a channel by UUID; optional text fields may be absent/null.
  if (!payload || typeof payload.channelId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.channelId)
    || ["from", "subject", "text", "messageId"].some(key => payload[key] != null && typeof payload[key] !== "string")) {
    return NextResponse.json({ error: "The body is not valid JSON." }, { status: 400 });
  }
  const signature = request.headers.get("x-arova-signature");
  if (!signature) return unverified();
  let channel: typeof channels.$inferSelect | undefined;
  try {
    [channel] = await db.select().from(channels).where(and(eq(channels.id, payload.channelId), eq(channels.kind, "email"), eq(channels.enabled, true))).limit(1);
  } catch {
    return unavailable();
  }
  if (!channel || !verify(channel.token, body.bytes, signature)) return unverified();

  const from = String(payload.from ?? "");
  const text = String(payload.text ?? "").trim();
  if (!text) return NextResponse.json({ ok: true, ignored: true });

  // Keep the legacy exact key for a supplied Message-ID. Refuse values that would be
  // truncated by the queue helper rather than colliding or replaying an old claim.
  const messageId = payload.messageId;
  let idempotencyKey: string;
  if (messageId == null) {
    // An absent provider identity cannot safely be deduplicated by content or timestamp.
    idempotencyKey = `email-request:${channel.id}:${randomUUID()}`;
  } else {
    if (typeof messageId !== "string" || !messageId.trim() || messageId.includes("\0")) {
      return NextResponse.json({ error: "The email message identifier is invalid or too long." }, { status: 400 });
    }
    idempotencyKey = `email:${channel.id}:${messageId}`;
    if (idempotencyKey.length > 200) {
      return NextResponse.json({ error: "The email message identifier is invalid or too long." }, { status: 400 });
    }
  }

  if (!channel.teamId) return NextResponse.json({ ok: true, refused: "The channel maps to no organisation yet." });
  let team: { id: string } | undefined;
  try {
    [team] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, channel.teamId), eq(teams.workspaceId, channel.workspaceId))).limit(1);
  } catch {
    return unavailable();
  }
  if (!team) return NextResponse.json({ ok: true, refused: "The channel maps to no organisation yet." });

  // The Hermes bar, by default: the sender allow-list rides in the vault credential next to the
  // SMTP envelope. A credential with no list allows nobody inbound — the safest default for email.
  let allowed: unknown = [];
  if (channel.credentialLabel) {
    try {
      const [credRow] = await db.select().from(credentials).where(and(eq(credentials.workspaceId, channel.workspaceId), eq(credentials.label, channel.credentialLabel))).limit(1);
      const envelope: unknown = credRow ? JSON.parse(decryptSecret(credRow.envelope, process.env.CREDENTIAL_ENCRYPTION_KEY)) : null;
      if (envelope && typeof envelope === "object" && "allowedSenders" in envelope) allowed = envelope.allowedSenders ?? [];
    } catch {
      // No vault or query detail in the public response. A corrected configuration can retry.
      return unavailable();
    }
  }
  if (!Array.isArray(allowed) || !allowed.every(sender => typeof sender === "string") || !allowed.some(sender => sender.toLowerCase() === from.toLowerCase())) {
    return NextResponse.json({ ok: true, refused: "The sender is not on this channel's allow-list." });
  }

  const content = text.slice(0, 4000);
  try {
    const enqueued = await db.transaction(async tx => {
      const job = await enqueueJob({
        workspaceId: channel.workspaceId,
        kind: "trigger_brief",
        subjectId: channel.id,
        payload: { teamId: team.id, label: `email:${from.slice(0, 60)}`, text: content, key: idempotencyKey },
        idempotencyKey,
        createdBy: "email",
      }, tx);
      if (!job.id) throw new Error("The email queue claim could not be confirmed.");
      if (!job.deduplicated) {
        await tx.insert(messages).values({ workspaceId: channel.workspaceId, teamId: team.id, role: "user", content, kind: "message", metadata: { viaEmail: channel.name, from } });
      }
      return job;
    });
    return NextResponse.json({ ok: true, queued: !enqueued.deduplicated, jobId: enqueued.id }, { status: 202 });
  } catch {
    // No confirmed admission; only an identified delivery can be safely retried as the same claim.
    return unavailable();
  }
}
