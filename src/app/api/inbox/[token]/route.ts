import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db } from "@/db";
import { agentInboxes, agents, messages } from "@/db/schema";
import { enqueueJob } from "@/lib/work-queue";
import { readTextWebhookBody } from "@/lib/channels/text-webhook-body";

export const dynamic = "force-dynamic";

/**
 * Spec 55 — a seat's inbound door. The token in the URL is the address and the credential at
 * once: a provider (or a person's automation) posts a normalized payload here, the message lands
 * in that seat's own thread, and the seat replies through the same reply path as chat (as a
 * durable job, so a crashed server cannot lose the ask). The sender allow-list is the identity
 * boundary: an inbox with no list allows nobody inbound — the Hermes default. A supplied
 * provider messageId identifies a durable admission; without one, each request is distinct.
 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  let inbox: typeof agentInboxes.$inferSelect | undefined;
  try {
    [inbox] = await db.select().from(agentInboxes).where(eq(agentInboxes.token, token)).limit(1);
  } catch {
    // Driver failures can include query parameters; never expose a token-bearing query.
    return NextResponse.json({ error: "Inbox admission is temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  if (!inbox || !inbox.enabled) return NextResponse.json({ error: "Unknown or disabled inbox." }, { status: 404 });

  const admitted = await readTextWebhookBody(request);
  if (!admitted.ok) return NextResponse.json({ error: admitted.status === 413 ? "The text webhook body exceeds 1 MiB." : "Invalid webhook body." }, { status: admitted.status });
  const payload = await admitted.reader.json().catch(() => null) as { from?: string; subject?: string; text?: string; messageId?: string } | null;
  const from = typeof payload?.from === "string" ? payload.from : "";
  const text = String(payload?.text ?? "").trim();
  if (!text) return NextResponse.json({ ok: true, ignored: true });

  if (!from || !Array.isArray(inbox.allowedSenders) || !inbox.allowedSenders.every(sender => typeof sender === "string") || !inbox.allowedSenders.some(sender => sender.toLowerCase() === from.toLowerCase())) {
    return NextResponse.json({ ok: true, refused: "The sender is not on this inbox's allow-list." });
  }
  const providedId = payload?.messageId;
  let idempotencyKey: string;
  if (providedId == null) {
    idempotencyKey = `inbox-request:${inbox.id}:${randomUUID()}`;
  } else {
    if (typeof providedId !== "string" || !providedId.trim() || providedId.includes("\0")) {
      return NextResponse.json({ error: "The inbox message identifier is invalid or too long." }, { status: 400 });
    }
    idempotencyKey = `inbox:${inbox.id}:${providedId}`;
    // Preserve exact legacy supplied keys without the queue helper's truncation.
    if (idempotencyKey.length > 200) {
      return NextResponse.json({ error: "The inbox message identifier is invalid or too long." }, { status: 400 });
    }
  }

  const [agent] = await db.select().from(agents).where(and(eq(agents.id, inbox.agentId), eq(agents.workspaceId, inbox.workspaceId))).limit(1);
  if (!agent || agent.status !== "ACTIVE" || agent.deletedAt) return NextResponse.json({ ok: true, refused: "The seat is paused or gone." });

  const subject = String(payload?.subject ?? "").slice(0, 200);
  const content = (subject ? `[${subject}] ` : "") + text.slice(0, 4000);
  // The generated internal row id binds new jobs to their admitted message; the provider id
  // remains only the occurrence claim. Existing legacy jobs are never rewritten.
  const messageId = randomUUID();
  try {
    const enqueued = await db.transaction(async tx => {
      const job = await enqueueJob({
        workspaceId: inbox.workspaceId,
        kind: "inbox_message",
        subjectId: agent.id,
        payload: { agentId: agent.id, messageId },
        idempotencyKey,
        createdBy: "inbox",
      }, tx);
      if (!job.id) throw new Error("The inbox queue claim could not be confirmed.");
      if (!job.deduplicated) {
        await tx.insert(messages).values({ id: messageId, workspaceId: inbox.workspaceId, agentId: agent.id, role: "user", content, kind: "message", metadata: { viaInbox: inbox.slug, from: from.slice(0, 120) } });
        const [updated] = await tx.update(agentInboxes).set({ lastInboundAt: new Date() })
          .where(and(eq(agentInboxes.id, inbox.id), eq(agentInboxes.workspaceId, inbox.workspaceId), eq(agentInboxes.enabled, true), eq(agentInboxes.token, token)))
          .returning({ id: agentInboxes.id });
        if (!updated) throw new Error("The inbox admission is no longer current.");
      }
      return job;
    });
    return NextResponse.json({ ok: true, queued: !enqueued.deduplicated, jobId: enqueued.id }, { status: 202 });
  } catch {
    // The same supplied provider id can safely retry without disclosing persistence details.
    return NextResponse.json({ error: "Inbox persistence is temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
