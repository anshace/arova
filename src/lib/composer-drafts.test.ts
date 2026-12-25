import { test } from "node:test";
import assert from "node:assert/strict";
import { composerScope, emptyComposerDraft, newDraftSession, resetDraftSession, composerAddress, readComposerDraft, updateComposerDraft, recoverComposerDraft, invalidateDraftSession, removeComposerAttachment, branchBlocksAttachments } from "./composer-drafts.ts";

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

test("removing an attachment removes its queued reference only, preserving text, other files and branch context", () => {
  const a = { id: "first", name: "same-name.txt", mime: "text/plain", size: 12 };
  const b = { ...a, id: "second" };
  const branching = { id: "earlier", content: "original" };
  const original = { text: "keep draft", files: [a, b], branching };
  const next = removeComposerAttachment(original, a.id);
  assert.deepEqual(next, { text: original.text, files: [b], branching });
  assert.deepEqual(original.files, [a, b]);
  assert.equal(removeComposerAttachment(next, "absent"), next);
  assert.equal(branchBlocksAttachments(original), true);
  assert.equal(branchBlocksAttachments(next), true);
  assert.equal(branchBlocksAttachments(removeComposerAttachment(next, b.id)), false);
  assert.equal(branchBlocksAttachments({ ...original, branching: null }), false);
});

test("a late different upload appends to the original conversation without restoring a removed reference", () => {
  let session = resetDraftSession(newDraftSession(), scope);
  const a = composerAddress(session, "agent", "first");
  const b = composerAddress(session, "agent", "second");
  const removed = { id: "removed", name: "removed.txt", mime: "text/plain", size: 1 };
  const remaining = { ...removed, id: "remaining" };
  const late = { ...removed, id: "late" };
  session = updateComposerDraft(session, a, d => ({ ...d, files: [removed, remaining] }));
  session = updateComposerDraft(session, b, d => ({ ...d, files: [removed] }));
  session = updateComposerDraft(session, a, d => removeComposerAttachment(d, removed.id));
  session = updateComposerDraft(session, a, d => ({ ...d, files: [...d.files, late] }));
  assert.deepEqual(readComposerDraft(session, a).files, [remaining, late]);
  assert.deepEqual(readComposerDraft(session, b).files, [removed]);
  const renewed = resetDraftSession(session, scope);
  assert.equal(updateComposerDraft(renewed, a, d => removeComposerAttachment(d, remaining.id)), renewed);
  assert.equal(updateComposerDraft(renewed, a, d => ({ ...d, files: [...d.files, late] })), renewed);
});
