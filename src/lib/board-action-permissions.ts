// The authenticated server remains authoritative. Share names with the UI so its
// controls reflect the dispatcher's owner-only gate (demo rules stay unchanged).
const ownerActions = new Set(["removePerson", "setPersonRole", "saveCredential", "deleteCredential", "createChannelConnection", "revokeChannelConnection"]);
export const isOwnerBoardAction = (action: string) => ownerActions.has(action);
