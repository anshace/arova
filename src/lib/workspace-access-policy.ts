/**
 * Access policy shared by workspace-scoped routes. A verified session outranks the legacy
 * demonstration cookie, and REQUIRE_SIGNIN never accepts that cookie as authorization.
 */
export type WorkspaceAccessMode = "read" | "write";
type WorkspaceActor = { workspaceId: string; role: string };
type Refusal = { ok: false; status: 401 | 403; error: string };
type Decision = Refusal | { ok: true; workspaceId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function decideWorkspaceAccess(actor: WorkspaceActor | null, demoCookie: string | undefined, requireSignin: boolean, mode: WorkspaceAccessMode): Decision {
  if (actor) {
    if (!UUID.test(actor.workspaceId)) return { ok: false, status: 401, error: "Workspace session missing. Refresh the page." };
    if (!["owner", "operator", "member", "viewer"].includes(actor.role)) return { ok: false, status: 403, error: "Your workspace membership has an invalid role. Contact its owner." };
    if (mode === "write" && actor.role === "viewer") return { ok: false, status: 403, error: "You are signed in as a viewer. Viewing is what this role can do — ask the owner for operator to act." };
    return { ok: true, workspaceId: actor.workspaceId };
  }
  if (requireSignin) return { ok: false, status: 401, error: "Sign-in is required on this server (REQUIRE_SIGNIN=1), and no session is present." };
  if (!demoCookie || !UUID.test(demoCookie)) return { ok: false, status: 401, error: "Workspace session missing. Refresh the page." };
  return { ok: true, workspaceId: demoCookie };
}
