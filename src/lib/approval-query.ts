import { and, eq, gt, isNull, notLike, sql, type SQL } from "drizzle-orm";
import { approvals } from "../db/schema.ts";

/** Keep the SQL predicate aligned with effectiveApprovalStatus and tokenVerdict. For a decision
 * use a new database statement after acquiring the row lock, not an earlier read's timestamp. */
export function actionableApprovalAt(workspaceId: string, at: Date | SQL = sql`statement_timestamp()`) {
  return and(eq(approvals.workspaceId, workspaceId), eq(approvals.status, "PENDING"), isNull(approvals.consumedAt), gt(approvals.expiresAt, at))!;
}

export function realActionableApprovalAt(workspaceId: string, at: Date | SQL = sql`statement_timestamp()`) {
  return and(actionableApprovalAt(workspaceId, at), notLike(approvals.detail, "Sample approval%"))!;
}
