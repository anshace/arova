import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { db } from "@/db";
import { channelConnections, channelEvents, teams } from "@/db/schema";
import { parseAppMention, senderAllowed } from "@/lib/channels/slack";
import { selectVerifiedSlackConnection, SLACK_CONNECTION_CANDIDATE_LIMIT } from "@/lib/channels/slack-connection-selection";
import { decryptSecret } from "@/lib/credentials";
import { enqueueJob } from "@/lib/work-queue";
import { parseSignedJsonObject, readSignedBody } from "@/lib/channels/signed-body";

export const dynamic = "force-dynamic";

function unverifiedConnection() {
  return NextResponse.json({ error: "The request signature did not verify." }, { status: 401, headers: { "Cache-Control": "no-store" } });
}

/**
 * Spec 21b — the Slack Events API ingress. Every request is untrusted until its signature verifies
 * against the mapped connection's own secret; the event id is the idempotency key (a duplicate is
 * acknowledged, never re-briefed); the sender allow-list is the identity boundary; and the brief it
 * enqueues is the same durable trigger_brief job the token door uses. The org channel stays the
 * record — Slack receives an acknowledgement and, later, the report as a projection.
 */
export async function POST(request: NextRequest) {
  const body = await readSignedBody(request);
  if (!body.ok) return NextResponse.json({ error: body.status === 413 ? "The signed webhook body exceeds 1 MiB." : "The body is not valid JSON." }, { status: body.status });
  const payload = parseSignedJsonObject(body.bytes);
  if (!payload || (payload.team_id != null && typeof payload.team_id !== "string")) {
    return NextResponse.json({ error: "The body is not valid JSON." }, { status: 400 });
  }

  const headers = {
    timestamp: request.headers.get("x-slack-request-timestamp"),
    signature: request.headers.get("x-slack-signature"),
  };
  if (!headers.timestamp || !headers.signature || typeof payload.team_id !== "string" || !payload.team_id) return unverifiedConnection();

  // A provider workspace id can map to several configured apps. Read one past the cap
  // and authenticate exactly one enabled connection; never accept a truncated match.
  let candidates: (typeof channelConnections.$inferSelect)[];
  try {
    candidates = await db.select().from(channelConnections)
      .where(and(eq(channelConnections.kind, "slack"), eq(channelConnections.externalId, payload.team_id), eq(channelConnections.enabled, true)))
      .orderBy(asc(channelConnections.id)).limit(SLACK_CONNECTION_CANDIDATE_LIMIT + 1);
  } catch {
    return NextResponse.json({ error: "Slack ingress is temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const candidate = selectVerifiedSlackConnection(candidates, headers, body.bytes, Date.now(), connection => {
    const sealed: unknown = JSON.parse(decryptSecret(connection.envelope, process.env.CREDENTIAL_ENCRYPTION_KEY));
    if (!sealed || typeof sealed !== "object" || !("signingSecret" in sealed)) return null;
    return typeof sealed.signingSecret === "string" ? sealed.signingSecret : null;
  });
  if (!candidate) return unverifiedConnection();

  if (payload.type === "url_verification" && typeof payload.challenge === "string") {
    return NextResponse.json({ challenge: payload.challenge });
  }

  const mention = parseAppMention(payload);
  if (!mention) return NextResponse.json({ ok: true, ignored: true });
  if (!candidate.teamId) return NextResponse.json({ ok: true, refused: "The connection maps to no organisation yet." });
  const [team] = await db.select({ id: teams.id }).from(teams)
    .where(and(eq(teams.id, candidate.teamId), eq(teams.workspaceId, candidate.workspaceId))).limit(1);
  if (!team) return NextResponse.json({ ok: true, refused: "The connection maps to no organisation yet." });

  // Persist the event receipt, its durable job and final admission status together. A concurrent
  // redelivery waits on the event claim; a failed enqueue/status update leaves no partial claim.
  const payloadHash = createHash("sha256").update(body.bytes).digest("hex");
  const idempotencyKey = `slack:${candidate.id}:${createHash("sha256").update(mention.eventId, "utf8").digest("hex")}`;
  try {
    const result = await db.transaction(async tx => {
      const [claimed] = await tx.insert(channelEvents)
        .values({ connectionId: candidate.id, externalId: mention.eventId, payloadHash, status: "RECEIVED" })
        .onConflictDoNothing({ target: [channelEvents.connectionId, channelEvents.externalId] })
        .returning({ id: channelEvents.id });
      if (!claimed) return { kind: "duplicate" } as const;

      if (!Array.isArray(candidate.allowedSenders) || !candidate.allowedSenders.every(sender => typeof sender === "string") || !senderAllowed(candidate.allowedSenders, mention.userId)) {
        await tx.update(channelEvents).set({ status: "REFUSED" }).where(eq(channelEvents.id, claimed.id));
        return { kind: "refused" } as const;
      }

      // Explicit event identity avoids conflating separate mentions in the same time window.
      const job = await enqueueJob({
        workspaceId: candidate.workspaceId,
        kind: "trigger_brief",
        subjectId: candidate.teamId,
        payload: { teamId: candidate.teamId, label: `slack:${mention.userId}`, text: mention.text, slack: { connectionId: candidate.id, channel: mention.channelId, threadTs: mention.threadTs } },
        idempotencyKey,
        createdBy: "slack",
      }, tx);
      if (!job.id) throw new Error("The Slack queue claim could not be confirmed.");
      await tx.update(channelEvents).set({ status: "QUEUED" }).where(eq(channelEvents.id, claimed.id));
      await tx.update(channelConnections).set({ lastEventAt: new Date() }).where(eq(channelConnections.id, candidate.id));
      return job.deduplicated ? { kind: "duplicate" } as const : { kind: "queued", jobId: job.id } as const;
    });
    if (result.kind === "duplicate") return NextResponse.json({ ok: true, duplicate: true });
    if (result.kind === "refused") return NextResponse.json({ ok: true, refused: "The sender is not on this connection's allow-list." });
    return NextResponse.json({ ok: true, queued: true, jobId: result.jobId }, { status: 202 });
  } catch {
    // No confirmed admission. A retry uses the same claims; do not disclose query contents.
    return NextResponse.json({ error: "Slack ingress is temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
