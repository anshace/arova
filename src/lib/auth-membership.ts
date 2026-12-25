/** Workspace admission policy for a verified identity. A revoked membership is not a
 * missing membership: signing in again must never undo the owner's removal decision. */
import { canBootstrapOwner, canEnrollOperator, type EnrollmentAttempt } from "./auth-enrollment.ts";

export const MEMBER_ROLES = ["owner", "operator", "viewer", "member"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];
type ExistingMembership = { role: string; removedAt: Date | null };
type Admission = { ok: true; role: MemberRole; write: "insert" | "promote" | "none" } | { ok: false; error: string };

export function decideSignInMembership(existing: ExistingMembership | undefined, ownerCount: number, attempt?: EnrollmentAttempt): Admission {
  if (existing?.removedAt) {
    return { ok: false, error: "Your access to this workspace was removed. Contact its owner." };
  }
  if (!existing) {
    if (attempt?.policy.required) {
      if (ownerCount === 0 && !canBootstrapOwner(attempt)) return { ok: false, error: "First-owner enrollment requires a verified OIDC email matching AUTH_BOOTSTRAP_OWNER_EMAIL. Contact the deployment administrator." };
      if (ownerCount > 0 && !canEnrollOperator(attempt)) return { ok: false, error: "New sign-ins require an explicitly allowed, verified OIDC email. Ask the owner to configure AUTH_ALLOWED_SIGNIN_EMAILS." };
    }
    // The optional demo retains its existing single-workspace enrollment policy.
    return { ok: true, role: ownerCount === 0 ? "owner" : "member", write: "insert" };
  }
  if (existing.role !== "owner" && existing.role !== "operator" && existing.role !== "viewer" && existing.role !== "member") {
    return { ok: false, error: "Your workspace membership has an invalid role. Contact its owner." };
  }
  // In production every active membership retains its stored role even if the owner is missing.
  // Only the optional legacy demo retains automatic ownerless-workspace recovery.
  if (ownerCount === 0 && !attempt?.policy.required) return { ok: true, role: "owner", write: "promote" };
  return { ok: true, role: existing.role, write: "none" };
}
