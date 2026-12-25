import type { DraftAddress, DraftEpoch } from "./composer-drafts";

export type MemoryKind = "note" | "decision" | "glossary";
export type MemoryProposal = { kind: MemoryKind; text: string };
export type TeamMemoryScratch = {
  draft: MemoryProposal;
  edit: { id: string; text: string } | null;
  proposals: MemoryProposal[];
};
export type TeamMemorySession = DraftEpoch & { teams: Record<string, TeamMemoryScratch> };

export const emptyTeamMemoryScratch = (): TeamMemoryScratch => ({ draft: { kind: "decision", text: "" }, edit: null, proposals: [] });

/** Scratch text and unsaved model proposals are page-memory only, scoped to the same
 * workspace/account generation as chat drafts. Never carry them into a new session. */
export function newTeamMemorySession(epoch: DraftEpoch): TeamMemorySession {
  return { scope: epoch.scope, generation: epoch.generation, teams: {} };
}

const ownsAddress = (session: TeamMemorySession, address: DraftAddress | null): address is DraftAddress =>
  !!address && session.scope === address.scope && session.generation === address.generation;

export function readTeamMemoryScratch(session: TeamMemorySession, address: DraftAddress | null): TeamMemoryScratch {
  return (ownsAddress(session, address) ? session.teams[address.key] : undefined) ?? emptyTeamMemoryScratch();
}

export function updateTeamMemoryScratch(session: TeamMemorySession, address: DraftAddress | null, update: (scratch: TeamMemoryScratch) => TeamMemoryScratch): TeamMemorySession {
  if (!ownsAddress(session, address)) return session;
  const current = readTeamMemoryScratch(session, address);
  const next = update(current);
  if (next === current) return session;
  const teams = { ...session.teams };
  if (!next.draft.text && next.draft.kind === "decision" && !next.edit && !next.proposals.length) delete teams[address.key];
  else teams[address.key] = next;
  return { ...session, teams };
}

/** A successful save acknowledges the exact submitted draft; don't erase newer typing. */
export function acknowledgeMemoryDraft(scratch: TeamMemoryScratch, submitted: MemoryProposal): TeamMemoryScratch {
  return scratch.draft.text === submitted.text && scratch.draft.kind === submitted.kind
    ? { ...scratch, draft: { ...scratch.draft, text: "" } } : scratch;
}

export function acknowledgeMemoryEdit(scratch: TeamMemoryScratch, submitted: NonNullable<TeamMemoryScratch["edit"]>): TeamMemoryScratch {
  return scratch.edit?.id === submitted.id && scratch.edit.text === submitted.text ? { ...scratch, edit: null } : scratch;
}

/** A save response belongs to the captured proposal list, not a replacement distillation. */
export function acknowledgeMemoryProposal(scratch: TeamMemoryScratch, submitted: MemoryProposal[], index: number): TeamMemoryScratch {
  const saved = submitted[index];
  return saved && scratch.proposals.includes(saved)
    ? { ...scratch, proposals: scratch.proposals.filter(proposal => proposal !== saved) } : scratch;
}
