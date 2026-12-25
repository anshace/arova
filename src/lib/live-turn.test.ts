import { test } from "node:test";
import assert from "node:assert/strict";
import { newDraftSession, resetDraftSession, composerScope, composerAddress } from "./composer-drafts.ts";
import { newLiveTurn, liveTurnForConversation, liveTurnInSession, updateLiveTurn, invalidateTurnRequest, hasStoredPending, type TurnOrigin, type TurnRequest } from "./live-turn.ts";

const scope = composerScope("workspace", { email: "fixture@example.invalid", role: "owner" });
const epoch = resetDraftSession(newDraftSession(), scope);
const address = composerAddress(epoch, "agent", "same-id")!;
const origin: TurnOrigin = { address, kind: "agent", id: "same-id", name: "Seat", responder: "Seat" };

test("a pending turn and its partial/tool/consult data are visible only to the exact conversation", () => {
  const turn = {
    ...newLiveTurn<string>(origin, "pending", []),
    stream: "partial",
    toolState: { name: "fixture tool", status: "running" },
    consulting: { from: "Seat", to: "Other", question: "fixture question" }
  };
  assert.equal(liveTurnForConversation(turn, address), turn);
  assert.equal(liveTurnForConversation(turn, composerAddress(epoch, "agent", "other-id")), null);
  assert.equal(liveTurnForConversation(turn, composerAddress(epoch, "team", "same-id")), null);
  assert.equal(liveTurnForConversation(turn, null), null);
});

test("late team posts stay in the originating channel when the displayed conversation changes", () => {
  const teamAddress = composerAddress(epoch, "team", "same-id")!;
  const team: TurnOrigin = { ...origin, address: teamAddress, kind: "team" };
  const first = newLiveTurn<string>(team, "brief", []);
  assert.equal(liveTurnForConversation(first, composerAddress(epoch, "team", "other")), null);
  const second = updateLiveTurn(first, team, turn => ({ ...turn, posts: ["landed post"], runId: "run-id" }));
  assert.equal(liveTurnForConversation(second, address), null);
  assert.deepEqual(liveTurnForConversation(second, teamAddress)?.posts, ["landed post"]);
  assert.equal(liveTurnForConversation(second, teamAddress)?.runId, "run-id");
});

test("workspace, account, logout and same-account new generation hide every field of an obsolete turn", () => {
  const turn = newLiveTurn(origin, "private prompt", []);
  assert.equal(liveTurnInSession(turn, epoch), turn);
  for (const different of [resetDraftSession(epoch, null), resetDraftSession(epoch, scope), resetDraftSession(epoch, composerScope("other-workspace", null)), resetDraftSession(epoch, composerScope("workspace", { email: "another@example.invalid", role: "owner" }))]) {
    assert.equal(liveTurnInSession(turn, different), null);
    assert.equal(liveTurnForConversation(turn, composerAddress(different, "agent", "same-id")), null);
  }
});

test("late events and completion cannot update or clear a different request even in the same conversation", () => {
  const later: TurnOrigin = { ...origin };
  const original = newLiveTurn(origin, "old prompt", []);
  const newer = newLiveTurn(later, "new prompt", []);
  assert.equal(updateLiveTurn(original, origin, current => ({ ...current, stream: "old reply" }))?.stream, "old reply");
  assert.equal(updateLiveTurn(newer, origin, () => null), newer);
  assert.equal(updateLiveTurn(newer, origin, current => ({ ...current, stream: "stale reply" })), newer);
  assert.equal(updateLiveTurn(newer, later, () => null), null);
});

test("stale unauthorized callbacks cannot abort a new request but matching invalidation aborts once", () => {
  const current = resetDraftSession(epoch, scope);
  const nowOrigin = { ...origin, address: composerAddress(current, "agent", "same-id")! };
  const request: TurnRequest = { origin: nowOrigin, controller: new AbortController(), invalidated: false };
  let aborts = 0;
  request.controller.signal.addEventListener("abort", () => { aborts++; });
  invalidateTurnRequest(request, epoch);
  assert.equal(request.invalidated, false);
  assert.equal(request.controller.signal.aborted, false);
  invalidateTurnRequest(request, current);
  invalidateTurnRequest(request);
  assert.equal(request.invalidated, true);
  assert.equal(request.controller.signal.aborted, true);
  assert.equal(aborts, 1);
});

test("a repeated prompt is echoed until a new stored user row arrives", () => {
  const turn = newLiveTurn(origin, "repeat me", ["previous-user"]);
  const previous = { id: "previous-user", role: "user", content: "repeat me" };
  assert.equal(hasStoredPending(turn, [previous]), false);
  assert.equal(hasStoredPending(turn, [previous, { id: "new-assistant", role: "assistant", content: "repeat me" }]), false);
  assert.equal(hasStoredPending(turn, [previous, { id: "new-user", role: "user", content: "repeat me" }]), true);
});
