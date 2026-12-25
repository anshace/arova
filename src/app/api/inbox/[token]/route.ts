import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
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
 * boundary: an inbox with no list allows nobody inbound — the Hermes default.
 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const [inbox] = await db.select().from(agentInboxes).where(eq(agentInboxes.token, token)).limit(1);
  if (!inbox || !inbox.enabled) return NextResponse.json({ error: "Unknown or disabled inbox." }, { status: 404 });

  const admitted = await readTextWebhookBody(request);
  if (!admitted.ok) return NextResponse.json({ error: admitted.status === 413 ? "The text webhook body exceeds 1 MiB." : "Invalid webhook body." }, { status: admitted.status });
  const payload = await admitted.reader.json().catch(() => null) as { from?: string; subject?: string; text?: string; messageId?: string } | null;
  const from = String(payload?.from ?? "").slice(0, 120);
  const text = String(payload?.text ?? "").trim();
  if (!text) return NextResponse.json({ ok: true, ignored: true });

  if (!inbox.allowedSenders.some(a => a.toLowerCase() === from.toLowerCase())) {
    return NextResponse.json({ ok: true, refused: "The sender is not on this inbox's allow-list." });
  }
  const [agent] = await db.select().from(agents).where(and(eq(agents.id, inbox.agentId), eq(agents.workspaceId, inbox.workspaceId))).limit(1);
  if (!agent || agent.status !== "ACTIVE" || agent.deletedAt) return NextResponse.json({ ok: true, refused: "The seat is paused or gone." });

  const subject = String(payload?.subject ?? "").slice(0, 200);
  const content = (subject ? `[${subject}] ` : "") + text.slice(0, 4000);
  await db.insert(messages).values({ workspaceId: inbox.workspaceId, agentId: agent.id, role: "user", content, kind: "message", metadata: { viaInbox: inbox.slug, from } });
  await db.update(agentInboxes).set({ lastInboundAt: new Date() }).where(eq(agentInboxes.id, inbox.id));

  const enqueued = await enqueueJob({
    workspaceId: inbox.workspaceId,
    kind: "inbox_message",
    subjectId: agent.id,
    payload: { agentId: agent.id },
    idempotencyKey: `inbox:${inbox.id}:${payload?.messageId ?? Date.now()}`,
    createdBy: "inbox",
  });
  return NextResponse.json({ ok: true, queued: !enqueued.deduplicated, jobId: enqueued.id }, { status: 202 });
}
