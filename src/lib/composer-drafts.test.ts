import { test } from "node:test";
import assert from "node:assert/strict";
import { composerScope, emptyComposerDraft, newDraftSession, resetDraftSession, composerAddress, readComposerDraft, updateComposerDraft, recoverComposerDraft, invalidateDraftSession } from "./composer-drafts.ts";

const scope = composerScope("workspace", { email: "fixture@example.invalid", role: "owner" });

test("draft content, uploaded files, and branch metadata stay with the exact seat or team", () => {
  let session = resetDraftSession(newDraftSession(), scope);
  const a = composerAddress(session, "agent", "same-id");
  const b = composerAddress(session, "agent", "other-id");
  const team = composerAddress(session, "team", "same-id");
  const file = { id: "file-id", name: "fixture.txt", mime: "text/plain", size: 12 };
  session = updateComposerDraft(session, a, () => ({ text: "first seat", files: [file], branching: { id: "old-message", content: "old" } }));
  session = updateComposerDraft(session, b, d => ({ ...d, text: "second seat" }));
  assert.deepEqual(readComposerDraft(session, team), emptyComposerDraft());
  session = updateComposerDraft(session, team, d => ({ ...d, text: "team draft" }));
  assert.equal(readComposerDraft(session, a).text, "first seat");
  assert.deepEqual(readComposerDraft(session, a).files, [file]);
  assert.equal(readComposerDraft(session, a).branching?.id, "old-message");
  assert.deepEqual(readComposerDraft(session, b), { text: "second seat", files: [], branching: null });
  session = updateComposerDraft(session, a, emptyComposerDraft);
  assert.deepEqual(readComposerDraft(session, a), emptyComposerDraft());
  assert.equal(readComposerDraft(session, team).text, "team draft");
});

test("late callbacks cannot resurrect draft data after logout, workspace change, or return to the same identity", () => {
  let session = resetDraftSession(newDraftSession(), scope);
  const before = composerAddress(session, "agent", "seat");
  session = updateComposerDraft(session, before, d => ({ ...d, text: "private unsent content" }));
  const signedOut = resetDraftSession(session, null);
  assert.deepEqual(signedOut.drafts, {});
  assert.equal(updateComposerDraft(signedOut, before, d => ({ ...d, text: "late" })), signedOut);
  const signedBackIn = resetDraftSession(signedOut, scope);
  assert.deepEqual(readComposerDraft(signedBackIn, before), emptyComposerDraft());
  assert.equal(updateComposerDraft(signedBackIn, before, d => ({ ...d, text: "late" })), signedBackIn);
  const other = resetDraftSession(session, composerScope("different-workspace", null));
  assert.deepEqual(other.drafts, {});
  assert.notEqual(composerScope("workspace", { email: "other@example.invalid", role: "owner" }), scope);
  assert.notEqual(composerScope("workspace", { email: "fixture@example.invalid", role: "viewer" }), scope);
});

test("failed sends recover the original conversation draft without replacing a new draft", () => {
  const first = { text: "submitted draft", files: [{ id: "file", name: "fixture.txt", mime: "text/plain", size: 9 }], branching: { id: "branch", content: "previous" } };
  const newer = { ...emptyComposerDraft(), text: "a new unsent idea" };
  assert.deepEqual(recoverComposerDraft(emptyComposerDraft(), first), first);
  assert.equal(recoverComposerDraft(newer, first), newer);
});

test("a stale unauthorized response cannot clear a draft from a newer generation", () => {
  const old = resetDraftSession(newDraftSession(), scope);
  const oldAddress = composerAddress(old, "agent", "seat")!;
  const next = resetDraftSession(old, scope);
  const nextAddress = composerAddress(next, "agent", "seat");
  const withDraft = updateComposerDraft(next, nextAddress, d => ({ ...d, text: "new session" }));
  assert.equal(invalidateDraftSession(withDraft, oldAddress), withDraft);
  assert.deepEqual(invalidateDraftSession(withDraft, next).drafts, {});
});
