/** Workspace admission policy for a verified identity. A revoked membership is not a
 * missing membership: signing in again must never undo the owner's removal decision. */
export type MemberRole = "owner" | "operator" | "viewer" | "member";
type ExistingMembership = { role: string; removedAt: Date | null };
type Admission = { ok: true; role: MemberRole; write: "insert" | "promote" | "none" } | { ok: false; error: string };

export function decideSignInMembership(existing: ExistingMembership | undefined, ownerCount: number): Admission {
  if (existing?.removedAt) {
    return { ok: false, error: "Your access to this workspace was removed. Contact its owner." };
  }
  if (!existing) {
    // Preserve the existing single-workspace enrollment policy for a genuinely new identity.
    return { ok: true, role: ownerCount === 0 ? "owner" : "member", write: "insert" };
  }
  if (existing.role !== "owner" && existing.role !== "operator" && existing.role !== "viewer" && existing.role !== "member") {
    return { ok: false, error: "Your workspace membership has an invalid role. Contact its owner." };
  }
  // Preserve ownerless-workspace recovery only for a membership that is still active.
  if (ownerCount === 0) return { ok: true, role: "owner", write: "promote" };
  return { ok: true, role: existing.role, write: "none" };
}
