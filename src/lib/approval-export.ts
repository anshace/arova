/** Snapshot evidence for JSON exports, without changing stored decisions or authorizing actions. */
import { getTableColumns, sql } from "drizzle-orm";
import { approvals } from "../db/schema.ts";
import { realActionableApprovalAt } from "./approval-query.ts";
import { effectiveApprovalStatus, type ApprovalState } from "./approval-state.ts";

/**
 * Every exported approval row uses the same DB statement clock. Millisecond precision matches
 * the board's Date-based check, and the SQL predicate is its existing real-actionable rule.
 */
export function approvalExportSelection(workspaceId: string) {
  const clock = sql`date_trunc('milliseconds', statement_timestamp())`;
  return {
    ...getTableColumns(approvals),
    approvalSnapshotMs: sql<number>`(extract(epoch from ${clock}) * 1000)::float8`,
    actionableAtSnapshot: sql<boolean>`${realActionableApprovalAt(workspaceId, clock)}`,
  };
}

type SnapshotFields = { approvalSnapshotMs: number; actionableAtSnapshot: boolean };

export function approvalExportEvidence<TRow extends ApprovalState>(rows: readonly (TRow & SnapshotFields)[]) {
  const clock = rows[0]?.approvalSnapshotMs;
  if (rows.length && (typeof clock !== "number" || !Number.isFinite(clock) || !Number.isFinite(new Date(clock).getTime()) || rows.some(row => row.approvalSnapshotMs !== clock))) {
    throw new Error("Approval export snapshot could not be established.");
  }
  const checkedAt = clock === undefined ? null : new Date(clock);
  return {
    approvalEvidence: { checkedAt: checkedAt?.toISOString() ?? null, scope: "exported-approval-rows" as const },
    approvals: rows.map(row => {
      const { approvalSnapshotMs, actionableAtSnapshot, ...stored } = row;
      const effectiveStatus = effectiveApprovalStatus(row, new Date(approvalSnapshotMs));
      // The SQL result is authoritative; fail closed if a malformed legacy row would diverge from
      // the board's view or is labeled sample. Keep the stored status exactly as exported before.
      const actionable = actionableAtSnapshot === true && effectiveStatus === "PENDING" && !row.detail?.startsWith("Sample approval");
      return { ...stored, effectiveStatus, actionableAtSnapshot: actionable };
    }),
  };
}
