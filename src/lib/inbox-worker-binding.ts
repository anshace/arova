/** Exact admitted-message boundary for queued inbox replies. No external action is started
 * for an unavailable/legacy binding, and possible dispatch failures are never blindly retried. */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { agents, jobs, messages } from "../db/schema.ts";
import type { ChatAgent, Reply, Turn } from "./board-core.ts";

export type InboxJobClaim = { jobId: string; workspaceId: string; workerId: string; attempt: number };
type InboxJobDatabase = Pick<NodePgDatabase, "select" | "update" | "transaction">;
type Refusal = "legacy" | "invalid" | "seat" | "message";
type InboxBinding = { ok: true; agent: ChatAgent; messageId: string; history: Turn[] } | { ok: false; reason: Refusal | "not-owned" };
type JobResult = "completed" | "refused" | "not-owned" | "uncertain";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refusalReason: Record<Refusal, string> = {
  legacy: "This inbox job has no exact admitted message reference; no reply was sent.",
  invalid: "This inbox job has an invalid seat or message reference; no reply was sent.",
  seat: "The inbox seat is paused, deleted or unavailable; no reply was sent.",
  message: "The admitted inbox message is unavailable; no reply was sent.",
};
const uncertainReason = "An inbox reply may have been attempted; inspect the retained evidence before retrying.";

function owned(claim: InboxJobClaim) {
  return and(eq(jobs.id, claim.jobId), eq(jobs.workspaceId, claim.workspaceId), eq(jobs.kind, "inbox_message"),
    eq(jobs.status, "RUNNING"), eq(jobs.workerId, claim.workerId), eq(jobs.attempts, claim.attempt));
}

async function claimCurrent(database: InboxJobDatabase, claim: InboxJobClaim): Promise<boolean> {
  const [job] = await database.select({ id: jobs.id }).from(jobs).where(owned(claim)).limit(1);
  return !!job;
}

async function finish(database: Pick<InboxJobDatabase, "update">, claim: InboxJobClaim, status: "SUCCEEDED" | "FAILED", reason: string | null): Promise<boolean> {
  const [row] = await database.update(jobs).set({ status, lastError: reason, leaseUntil: null, updatedAt: new Date() })
    .where(owned(claim)).returning({ id: jobs.id });
  return !!row;
}

async function readBinding(database: InboxJobDatabase, claim: InboxJobClaim, subjectId: string | null, payload: unknown): Promise<InboxBinding> {
  if (!await claimCurrent(database, claim)) return { ok: false, reason: "not-owned" };
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { ok: false, reason: "invalid" };
  const p = payload as Record<string, unknown>;
  if (p.messageId == null) return { ok: false, reason: "legacy" };
  if (!subjectId || !uuid.test(subjectId) || typeof p.agentId !== "string" || !uuid.test(p.agentId)
    || p.agentId.toLowerCase() !== subjectId.toLowerCase() || typeof p.messageId !== "string" || !uuid.test(p.messageId)) {
    return { ok: false, reason: "invalid" };
  }
  const agentId = subjectId.toLowerCase(), messageId = p.messageId.toLowerCase();
  const [agent] = await database.select().from(agents).where(and(eq(agents.id, agentId), eq(agents.workspaceId, claim.workspaceId),
    eq(agents.status, "ACTIVE"), isNull(agents.deletedAt))).limit(1);
  if (!agent) return { ok: false, reason: "seat" };

  const target = and(eq(messages.id, messageId), eq(messages.workspaceId, claim.workspaceId), eq(messages.agentId, agentId),
    eq(messages.role, "user"), eq(messages.kind, "message"));
  const [asked] = await database.select({ role: messages.role, content: messages.content, kind: messages.kind })
    .from(messages).where(target).limit(1);
  if (!asked) return { ok: false, reason: "message" };
  // Use the exact database timestamp, not a JS Date rounded to milliseconds. The row id
  // supplies a stable tie-breaker at equal timestamps; the addressed user turn is always last.
  const cutoff = database.select({ createdAt: messages.createdAt, id: messages.id }).from(messages).where(target).limit(1);
  const prior = await database.select({ role: messages.role, content: messages.content, kind: messages.kind }).from(messages)
    .where(and(eq(messages.workspaceId, claim.workspaceId), eq(messages.agentId, agentId),
      sql`(${messages.createdAt}, ${messages.id}) < ${cutoff}`))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(63);
  return { ok: true, agent, messageId, history: [...prior.reverse(), asked] };
}

/**
 * The owned, bound inbox job may dispatch only for its admitted message. A known pre-dispatch
 * database failure can bubble to the normal queue retry path; once reply work may run, retain a
 * truthful terminal/uncertain outcome instead. Commit the reply and success together, after dispatch.
 */
export async function runBoundInboxJob(
  database: InboxJobDatabase, claim: InboxJobClaim, subjectId: string | null, payload: unknown,
  replyFor: (agent: ChatAgent, history: Turn[]) => Promise<Reply>,
): Promise<JobResult> {
  const binding = await readBinding(database, claim, subjectId, payload);
  if (!binding.ok) {
    if (binding.reason === "not-owned") return "not-owned";
    return await finish(database, claim, "FAILED", refusalReason[binding.reason]) ? "refused" : "not-owned";
  }
  if (!await claimCurrent(database, claim)) return "not-owned";

  try {
    // Treat the whole reply path as potentially effectful, including a lost model acknowledgement.
    const reply = await replyFor(binding.agent, binding.history);
    // The conditional UPDATE takes the row lock and fences the original attempt. Under
    // PostgreSQL MVCC it is not observable as SUCCEEDED until the reply insert commits too.
    // No model/tool work runs inside this short transaction.
    return await database.transaction<JobResult>(async tx => {
      if (!await finish(tx, claim, "SUCCEEDED", null)) return "uncertain";
      const [stored] = await tx.insert(messages).values({
        workspaceId: claim.workspaceId, agentId: binding.agent.id, role: "assistant",
        content: reply.content, kind: reply.kind, metadata: { ...reply.metadata, replyToInboxMessageId: binding.messageId },
      }).returning({ id: messages.id });
      if (!stored?.id) throw new Error("Inbox reply persistence was not acknowledged.");
      return "completed";
    });
  } catch {
    // Do not send an uncertain reply through generic retries. If even the terminal write is
    // unavailable, leave the RUNNING claim for inspection instead of creating a second reply.
    try { await finish(database, claim, "FAILED", uncertainReason); } catch { /* no confirmed terminal write */ }
    return "uncertain";
  }
}
