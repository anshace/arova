import { and, desc, eq, gt, inArray, isNull, notLike, sql, type SQL } from "drizzle-orm";
import { approvals } from "../db/schema.ts";
import { ARGUMENTS_HASH_LENGTH, ARGUMENTS_HASH_PATTERN, MODEL_ACTION_APPROVAL_TARGET } from "./approval-hash-version.ts";

/** Keep the SQL predicate aligned with effectiveApprovalStatus and tokenVerdict. For a decision
 * use a new database statement after acquiring the row lock, not an earlier read's timestamp. */
export function actionableApprovalAt(workspaceId: string, at: Date | SQL = sql`statement_timestamp()`) {
  return and(
    eq(approvals.workspaceId, workspaceId), eq(approvals.status, "PENDING"), isNull(approvals.consumedAt), gt(approvals.expiresAt, at),
    eq(approvals.target, MODEL_ACTION_APPROVAL_TARGET),
    sql`${approvals.argumentsHash} ~ ${ARGUMENTS_HASH_PATTERN}`,
    sql`length(${approvals.argumentsHash}) = ${ARGUMENTS_HASH_LENGTH}`,
  )!;
}

export function realActionableApprovalAt(workspaceId: string, at: Date | SQL = sql`statement_timestamp()`) {
  return and(actionableApprovalAt(workspaceId, at), notLike(approvals.detail, "Sample approval%"))!;
}

/** Refusals are counted in actual decision order, not request creation order. Legacy decisions
 * lacking a recorded consumption timestamp are genuine terminal history, but their exact time
 * is unknown: put them after all known decisions, and use creation/id only for deterministic
 * fallback ordering within that group. */
export function realApprovalDecisionHistory(workspaceId: string, agentId: string) {
  return {
    filter: and(
      eq(approvals.workspaceId, workspaceId), eq(approvals.agentId, agentId),
      inArray(approvals.status, ["APPROVED", "REJECTED"]), notLike(approvals.detail, "Sample approval%"),
    )!,
    order: [sql`${approvals.consumedAt} desc nulls last`, desc(approvals.createdAt), desc(approvals.id)],
  };
}
