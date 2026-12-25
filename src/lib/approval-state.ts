/** Approval rows are historical evidence. Derive a view state without rewriting the stored decision. */
export type ApprovalState = { status: string; expiresAt: string | Date; consumedAt: string | Date | null };

export function effectiveApprovalStatus(approval: ApprovalState, now: Date): string {
  if (approval.status !== "PENDING") return approval.status;
  if (approval.consumedAt !== null) return "CONSUMED";
  const expiry = (typeof approval.expiresAt === "string" ? new Date(approval.expiresAt) : approval.expiresAt).getTime();
  return Number.isFinite(expiry) && expiry > now.getTime() ? "PENDING" : "EXPIRED";
}

/** Both timestamps are server values, so the reader's clock skew cannot cause an early reload loop. */
export function approvalRefreshDelay(checkedAtMs: number | undefined, nextExpiryMs: number | null | undefined): number | null {
  if (checkedAtMs === undefined || nextExpiryMs == null || !Number.isFinite(checkedAtMs) || !Number.isFinite(nextExpiryMs) || nextExpiryMs <= checkedAtMs) return null;
  return Math.min(nextExpiryMs - checkedAtMs + 50, 2_147_483_647);
}
