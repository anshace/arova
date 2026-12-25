import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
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
 * job the other doors use, idempotent on the provider's Message-ID.
 */
function verify(secret: string, raw: Uint8Array, header: string | null): boolean {
  if (!secret || !header) return false;
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from("sha256=" + expected);
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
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
  const [channel] = await db.select().from(channels).where(and(eq(channels.id, payload.channelId), eq(channels.kind, "email"), eq(channels.enabled, true))).limit(1);
  if (!channel) return NextResponse.json({ ok: true, ignored: "No enabled email channel carries that id." }, { status: 404 });
  const signed = verify(channel.token, body.bytes, request.headers.get("x-arova-signature"));
  if (!signed) return NextResponse.json({ error: "The signature did not verify." }, { status: 401 });

  const from = String(payload.from ?? "");
  const text = String(payload.text ?? "").trim();
  if (!text) return NextResponse.json({ ok: true, ignored: true });
  if (!channel.teamId) return NextResponse.json({ ok: true, refused: "The channel maps to no organisation yet." });
  const [team] = await db.select().from(teams).where(eq(teams.id, channel.teamId)).limit(1);
  if (!team) return NextResponse.json({ ok: true, refused: "The channel maps to no organisation yet." });

  // The Hermes bar, by default: the sender allow-list rides in the vault credential next to the
  // SMTP envelope. A credential with no list allows nobody inbound — the safest default for email.
  let allowed: string[] = [];
  if (channel.credentialLabel) {
    const [credRow] = await db.select().from(credentials).where(and(eq(credentials.workspaceId, channel.workspaceId), eq(credentials.label, channel.credentialLabel))).limit(1);
    const envelope = credRow ? JSON.parse(decryptSecret(credRow.envelope, process.env.CREDENTIAL_ENCRYPTION_KEY)) as { allowedSenders?: string[] } : null;
    allowed = envelope?.allowedSenders ?? [];
  }
  if (!allowed.some(a => a.toLowerCase() === from.toLowerCase())) {
    return NextResponse.json({ ok: true, refused: "The sender is not on this channel's allow-list." });
  }
  await db.insert(messages).values({ workspaceId: channel.workspaceId, teamId: team.id, role: "user", content: text.slice(0, 4000), kind: "message", metadata: { viaEmail: channel.name, from } });
  const enqueued = await enqueueJob({
    workspaceId: channel.workspaceId,
    kind: "trigger_brief",
    subjectId: channel.id,
    payload: { teamId: team.id, label: `email:${from.slice(0, 60)}`, text: text.slice(0, 4000), key: `email:${payload.messageId ?? Date.now()}` },
    idempotencyKey: `email:${channel.id}:${payload.messageId ?? Date.now()}`,
    createdBy: "email",
  });
  return NextResponse.json({ ok: true, queued: !enqueued.deduplicated, jobId: enqueued.id }, { status: 202 });
}
