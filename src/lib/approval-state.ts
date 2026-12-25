import { isCurrentArgumentsHash, MODEL_ACTION_APPROVAL_TARGET, REAPPROVAL_REQUIRED } from "./approval-hash-version.ts";

/** Approval rows are historical evidence. Derive a view state without rewriting the stored decision. */
export type ApprovalState = { status: string; expiresAt: string | Date; consumedAt: string | Date | null; argumentsHash: string; target: string; detail?: string };

export function effectiveApprovalStatus(approval: ApprovalState, now: Date): string {
  if (approval.status !== "PENDING") return approval.status;
  if (approval.consumedAt !== null) return "CONSUMED";
  const expiry = (typeof approval.expiresAt === "string" ? new Date(approval.expiresAt) : approval.expiresAt).getTime();
  if (!Number.isFinite(expiry) || !(expiry > now.getTime())) return "EXPIRED";
  // Sample cards are explicitly non-actionable at every decision and count surface.
  if (approval.detail?.startsWith("Sample approval")) return "PENDING";
  if (!isCurrentArgumentsHash(approval.argumentsHash) || approval.target !== MODEL_ACTION_APPROVAL_TARGET) return REAPPROVAL_REQUIRED;
  return "PENDING";
}

/** Both timestamps are server values, so the reader's clock skew cannot cause an early reload loop. */
export function approvalRefreshDelay(checkedAtMs: number | undefined, nextExpiryMs: number | null | undefined): number | null {
  if (checkedAtMs === undefined || nextExpiryMs == null || !Number.isFinite(checkedAtMs) || !Number.isFinite(nextExpiryMs) || nextExpiryMs <= checkedAtMs) return null;
  return Math.min(nextExpiryMs - checkedAtMs + 50, 2_147_483_647);
}
