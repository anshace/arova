import { and, eq, sql } from "drizzle-orm";
import type { db } from "../db/index.ts";
import { approvals, events } from "../db/schema.ts";
import { realActionableApprovalAt } from "./approval-query.ts";
import { REAPPROVAL_MESSAGE } from "./approval-hash-version.ts";
import { verifyModelApprovalBinding } from "./policy.ts";

/** Decide only the locked, still-actionable record; decisions are evidence, not external actions. */
export async function recordApprovalDecision(database: Pick<typeof db, "transaction">, workspaceId: string, approvalId: string, decision: "APPROVED" | "REJECTED") {
  await database.transaction(async tx => {
    const [approval] = await tx.select().from(approvals)
      .where(and(eq(approvals.id, approvalId), eq(approvals.workspaceId, workspaceId))).limit(1).for("update");
    if (!approval || approval.status !== "PENDING" || approval.consumedAt) throw new Error("Approval is no longer pending");
    if (approval.detail.startsWith("Sample approval")) throw new Error("Sample approvals cannot be decided.");
    if (!verifyModelApprovalBinding(approval)) throw new Error(REAPPROVAL_MESSAGE);
    // The predicate's DB statement clock is evaluated after the row lock was acquired.
    const [decided] = await tx.update(approvals).set({ status: decision, consumedAt: sql`statement_timestamp()` })
      .where(and(eq(approvals.id, approval.id), realActionableApprovalAt(workspaceId)))
      .returning({ id: approvals.id });
    if (!decided) throw new Error("This approval expired — stale requests do not decide. Ask the seat to raise it again.");
    await tx.insert(events).values({ workspaceId, agentId: approval.agentId, type: `approval.${decision.toLowerCase()}`, detail: approval.title });
  });
}
