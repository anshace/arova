import { test } from "node:test";
import assert from "node:assert/strict";
import { composerScope, newDraftSession, resetDraftSession } from "./composer-drafts.ts";
import { credentialRevealScope, secretRevealContext, newSecretReveal, newRevealTicket, readSecretReveal, beginSecretReveal, completeSecretReveal, hideSecretReveal } from "./secret-reveal.ts";

const scope = composerScope("fixture-workspace", { email: "fixture@example.invalid", role: "owner" });
const epoch = resetDraftSession(newDraftSession(), scope);
const team = secretRevealContext(epoch, scope, "trigger:team-a")!;
const other = secretRevealContext(epoch, scope, "trigger:team-b")!;
const channels = secretRevealContext(epoch, scope, "channel-creation")!;

test("an authorized role or anonymous demo may reveal a creation value; viewer, invalid and signed-out locked scope may not", () => {
  for (const role of ["owner", "operator", "member"]) assert.equal(credentialRevealScope(scope, true, role), scope);
  assert.equal(credentialRevealScope(scope, false, null), scope);
  for (const role of ["viewer", "unknown", ""]) assert.equal(credentialRevealScope(scope, false, role), null);
  assert.equal(credentialRevealScope(scope, true, null), null);
  assert.equal(credentialRevealScope(null, false, "owner"), null);
});

test("reveals are visible only in their exact view and workspace/account generation", () => {
  const ticket = newRevealTicket(team)!;
  const state = completeSecretReveal(beginSecretReveal(newSecretReveal<string>(team), ticket), ticket, "fixture display");
  assert.equal(readSecretReveal(state, team), "fixture display");
  for (const context of [other, channels, null, secretRevealContext(resetDraftSession(epoch, scope), scope, "trigger:team-a"), secretRevealContext(epoch, null, "trigger:team-a")]) {
    assert.equal(readSecretReveal(state, context), null);
  }
  assert.notEqual(secretRevealContext(epoch, scope, "trigger:team-a"), secretRevealContext(epoch, scope, "trigger:team-b"));
  assert.equal(secretRevealContext(epoch, composerScope("other-workspace", null), "trigger:team-a"), null);
});

test("returning to the exact same pane still discards a prior opening's asynchronous reveal", () => {
  const old = newRevealTicket(team)!;
  const first = beginSecretReveal(newSecretReveal<string>(team), old);
  assert.equal(first.ticket, old);
  const reopened = newSecretReveal<string>(team);
  assert.equal(completeSecretReveal(reopened, old, "obsolete value"), reopened);
  const current = newRevealTicket(team)!;
  const pending = beginSecretReveal(reopened, current);
  assert.equal(completeSecretReveal(pending, old, "obsolete value"), pending);
  const done = completeSecretReveal(pending, current, "fresh value");
  assert.equal(readSecretReveal(done, team), "fresh value");
  assert.equal(completeSecretReveal(done, current, "duplicate callback"), done);
});

test("closing or explicit Hide destroys the local display and ticket", () => {
  const first = newRevealTicket(channels)!;
  const ready = completeSecretReveal(beginSecretReveal(newSecretReveal<string>(channels), first), first, "fixture display");
  const next = newRevealTicket(channels)!;
  const pending = beginSecretReveal(ready, next);
  const hidden = hideSecretReveal(pending, channels);
  assert.equal(hidden.value, null);
  assert.equal(hidden.ticket, null);
  assert.equal(completeSecretReveal(hidden, next, "late value"), hidden);
  assert.equal(hideSecretReveal(ready, other), ready);
  assert.equal(readSecretReveal(newSecretReveal<string>(channels), channels), null);
});

test("the latest creation ticket wins and a failed replacement does not discard the current reveal", () => {
  const first = newRevealTicket(channels)!;
  const second = newRevealTicket(channels)!;
  const third = newRevealTicket(channels)!;
  const initial = beginSecretReveal(newSecretReveal<string>(channels), first);
  const replacement = beginSecretReveal(initial, second);
  assert.equal(completeSecretReveal(replacement, first, "old value"), replacement);
  const displayed = completeSecretReveal(replacement, second, "fixture display");
  const failed = completeSecretReveal(beginSecretReveal(displayed, third), third);
  assert.equal(failed.value, "fixture display");
  assert.equal(failed.ticket, null);
});

test("known stale workspace or account invalidation prevents beginning or completing a reveal", () => {
  assert.equal(newRevealTicket(null), null);
  const old = newRevealTicket(channels)!;
  const invalidated = newSecretReveal<string>(secretRevealContext(epoch, null, "channel-creation"));
  assert.equal(beginSecretReveal(invalidated, old), invalidated);
  assert.equal(completeSecretReveal(invalidated, old, "obsolete value"), invalidated);
  assert.equal(readSecretReveal(invalidated, channels), null);
});
