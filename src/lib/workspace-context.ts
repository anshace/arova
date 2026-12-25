/**
 * A workspace switch changes the current browser session's workspace, but an older tab may
 * still be displaying the former board. The displayed id is a consistency precondition,
 * NEVER an authentication credential; the session still decides the actual workspace.
 */
export const WORKSPACE_CONTEXT_HEADER = "x-arova-workspace";
export const WORKSPACE_CHANGED = "WORKSPACE_CHANGED";
export const WORKSPACE_CHANGED_MESSAGE = "Your active workspace changed. Refresh this page before taking an action.";

export function expectedWorkspaceHeaders(workspaceId: string | null | undefined): Record<string, string> {
  return workspaceId ? { [WORKSPACE_CONTEXT_HEADER]: workspaceId } : {};
}

export function checkExpectedWorkspace(expected: string | null, actual: string, required: boolean):
  { ok: true } | { ok: false; status: 409; code: typeof WORKSPACE_CHANGED; error: string } {
  if ((!expected && required) || (expected !== null && expected.toLowerCase() !== actual.toLowerCase())) {
    return { ok: false, status: 409, code: WORKSPACE_CHANGED, error: WORKSPACE_CHANGED_MESSAGE };
  }
  return { ok: true };
}
