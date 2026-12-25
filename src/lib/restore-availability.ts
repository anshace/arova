export const MAX_RESTORE_BYTES = 32 * 1024 * 1024;

/** Required-sign-in installations have the membership-only workspace boundary needed for
 * explicit restored-workspace selection. Demo cookie sessions retain exports, not restoration. */
export function authenticatedRestoreAvailability(requiredSignin: boolean, role: string | null): { available: boolean; reason: string } {
  if (!requiredSignin) return { available: false, reason: "Workspace restore is available only on a required-sign-in server (REQUIRE_SIGNIN=1). Demo JSON exports remain available." };
  if (role !== "owner") return { available: false, reason: "Only a signed-in owner can restore a workspace. JSON exports remain available." };
  return { available: true, reason: "Restore creates a separate paused workspace owned only by you. Your current workspace stays selected until you explicitly switch." };
}
