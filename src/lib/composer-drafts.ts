/** Unsent composer data is page-memory only. A session generation invalidates late callbacks
 * after sign-out, an unauthorized response, or a workspace/account change. */
export type ComposerDraft = {
  text: string;
  files: { id: string; name: string; mime: string; size: number }[];
  branching: { id: string; content: string } | null;
};
export type DraftSession = { scope: string | null; generation: number; drafts: Record<string, ComposerDraft> };
export type DraftAddress = { scope: string; generation: number; key: string };
export type DraftEpoch = Pick<DraftSession, "scope" | "generation">;

export const emptyComposerDraft = (): ComposerDraft => ({ text: "", files: [], branching: null });
export const newDraftSession = (): DraftSession => ({ scope: null, generation: 0, drafts: {} });

export function composerScope(workspaceId: string, actor: { email: string; role: string } | null): string {
  return JSON.stringify([workspaceId, actor?.email ?? null, actor?.role ?? null]);
}

export function resetDraftSession(session: DraftSession, scope: string | null): DraftSession {
  return { scope, generation: session.generation + 1, drafts: {} };
}

/** A late 401 from an obsolete account/session cannot erase a newer session's draft. */
export function invalidateDraftSession(session: DraftSession, origin?: DraftEpoch): DraftSession {
  if (origin && (session.scope !== origin.scope || session.generation !== origin.generation)) return session;
  return resetDraftSession(session, null);
}

export function composerAddress(session: DraftSession, kind: "agent" | "team", id: string | null): DraftAddress | null {
  if (!session.scope || !id) return null;
  return { scope: session.scope, generation: session.generation, key: JSON.stringify([kind, id]) };
}

const withinSession = (session: DraftSession, address: DraftAddress | null): address is DraftAddress =>
  address !== null && session.scope === address.scope && session.generation === address.generation;

export function readComposerDraft(session: DraftSession, address: DraftAddress | null): ComposerDraft {
  return (withinSession(session, address) ? session.drafts[address.key] : undefined) ?? emptyComposerDraft();
}

const isEmpty = (draft: ComposerDraft): boolean => !draft.text && !draft.files.length && !draft.branching;

export function updateComposerDraft(session: DraftSession, address: DraftAddress | null, update: (draft: ComposerDraft) => ComposerDraft): DraftSession {
  if (!withinSession(session, address)) return session;
  const current = readComposerDraft(session, address);
  const next = update(current);
  if (next === current) return session;
  const drafts = { ...session.drafts };
  if (isEmpty(next)) delete drafts[address.key];
  else drafts[address.key] = next;
  return { ...session, drafts };
}

/** Remove only the queued reference; this does not remove server-stored bytes or sent messages. */
export function removeComposerAttachment(draft: ComposerDraft, id: string): ComposerDraft {
  if (!draft.files.some(file => file.id === id)) return draft;
  return { ...draft, files: draft.files.filter(file => file.id !== id) };
}

/** resendFromMessage accepts text, not attachment refs. Do not silently discard queued files. */
export function branchBlocksAttachments(draft: ComposerDraft): boolean {
  return !!draft.branching && draft.files.length > 0;
}

/** On failure, recover the submitted draft if the user has not already started another.
 * Never overwrite a new draft typed while the previous request was running. */
export function recoverComposerDraft(current: ComposerDraft, submitted: ComposerDraft): ComposerDraft {
  return isEmpty(current) ? submitted : current;
}
