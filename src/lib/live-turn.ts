import type { DraftAddress, DraftEpoch } from "./composer-drafts";

export type TurnOrigin = {
  address: DraftAddress;
  kind: "agent" | "team";
  id: string;
  name: string;
  responder: string;
};
export type LiveTurn<Post> = {
  origin: TurnOrigin;
  pending: string;
  stream: string;
  consulting: { from: string; to: string; question: string } | null;
  toolState: { name: string; status: string; detail?: string } | null;
  posts: Post[];
  runId: string | null;
  previousUserIds: ReadonlySet<string>;
};
export type TurnRequest = { origin: TurnOrigin; controller: AbortController; invalidated: boolean };

export const sameEpoch = (a: DraftEpoch, b: DraftEpoch): boolean =>
  a.scope === b.scope && a.generation === b.generation;

export function newLiveTurn<Post>(origin: TurnOrigin, pending: string, previousUserIds: Iterable<string>): LiveTurn<Post> {
  return { origin, pending, stream: "", consulting: null, toolState: null, posts: [], runId: null, previousUserIds: new Set(previousUserIds) };
}

export function liveTurnInSession<Post>(turn: LiveTurn<Post> | null, epoch: DraftEpoch): LiveTurn<Post> | null {
  return turn && sameEpoch(turn.origin.address, epoch) ? turn : null;
}

export function liveTurnForConversation<Post>(turn: LiveTurn<Post> | null, address: DraftAddress | null): LiveTurn<Post> | null {
  return turn && address && sameEpoch(turn.origin.address, address) && turn.origin.address.key === address.key ? turn : null;
}

/** An already-completed request must never update or clear a replacement turn. */
export function updateLiveTurn<Post>(turn: LiveTurn<Post> | null, origin: TurnOrigin, update: (turn: LiveTurn<Post>) => LiveTurn<Post> | null): LiveTurn<Post> | null {
  return turn?.origin === origin ? update(turn) : turn;
}

/** An unauthorized callback belonging to an obsolete generation cannot abort today's request. */
export function invalidateTurnRequest(request: TurnRequest | null, epoch?: DraftEpoch): void {
  if (!request || request.invalidated || (epoch && !sameEpoch(request.origin.address, epoch))) return;
  request.invalidated = true;
  request.controller.abort();
}

/** A repeat of an older prompt is still a new request and should still have an optimistic echo. */
export function hasStoredPending(turn: LiveTurn<unknown> | null, messages: readonly { id: string; role: string; content: string }[]): boolean {
  return !!turn && messages.some(m => m.role === "user" && m.content === turn.pending && !turn.previousUserIds.has(m.id));
}
