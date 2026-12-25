import { test } from "node:test";
import assert from "node:assert/strict";
import { composerScope, newDraftSession, resetDraftSession, composerAddress } from "./composer-drafts.ts";
import { emptyTeamMemoryScratch, newTeamMemorySession, readTeamMemoryScratch, updateTeamMemoryScratch, acknowledgeMemoryDraft, acknowledgeMemoryEdit, acknowledgeMemoryProposal, type MemoryProposal } from "./team-memory-scratch.ts";

const scope = composerScope("workspace", { email: "fixture@example.invalid", role: "owner" });
const epoch = resetDraftSession(newDraftSession(), scope);
const teamA = composerAddress(epoch, "team", "A");
const teamB = composerAddress(epoch, "team", "B");

test("the unsent note, kind, edit and distilled proposals are private to each exact team", () => {
  let session = newTeamMemorySession(epoch);
  const noteA = { kind: "glossary" as const, text: "team A note" };
  const proposalA = { kind: "decision" as const, text: "team A candidate" };
  session = updateTeamMemoryScratch(session, teamA, s => ({ ...s, draft: noteA, edit: { id: "note-a", text: "editing A" }, proposals: [proposalA] }));
  assert.deepEqual(readTeamMemoryScratch(session, teamB), emptyTeamMemoryScratch());
  session = updateTeamMemoryScratch(session, teamB, s => ({ ...s, draft: { kind: "note", text: "team B note" }, edit: { id: "note-b", text: "editing B" } }));
  assert.deepEqual(readTeamMemoryScratch(session, teamA), { draft: noteA, edit: { id: "note-a", text: "editing A" }, proposals: [proposalA] });
  assert.deepEqual(readTeamMemoryScratch(session, teamB), { draft: { kind: "note", text: "team B note" }, edit: { id: "note-b", text: "editing B" }, proposals: [] });
});

test("a delayed distillation is updated in its original team, not in the selected team", () => {
  let session = newTeamMemorySession(epoch);
  const a = { kind: "note" as const, text: "A-only candidate" };
  const b = { kind: "decision" as const, text: "B-only candidate" };
  session = updateTeamMemoryScratch(session, teamB, s => ({ ...s, proposals: [b] }));
  session = updateTeamMemoryScratch(session, teamA, s => ({ ...s, proposals: [a] }));
  assert.deepEqual(readTeamMemoryScratch(session, teamB).proposals, [b]);
  assert.deepEqual(readTeamMemoryScratch(session, teamA).proposals, [a]);
});

test("logout, role/account/workspace changes and same-account re-entry reject obsolete callbacks", () => {
  const old = updateTeamMemoryScratch(newTeamMemorySession(epoch), teamA, s => ({ ...s, draft: { kind: "note", text: "private" } }));
  for (const nextEpoch of [resetDraftSession(epoch, null), resetDraftSession(epoch, scope), resetDraftSession(epoch, composerScope("other", null)), resetDraftSession(epoch, composerScope("workspace", { email: "other@example.invalid", role: "owner" })), resetDraftSession(epoch, composerScope("workspace", { email: "fixture@example.invalid", role: "viewer" }))]) {
    const next = newTeamMemorySession(nextEpoch);
    assert.deepEqual(next.teams, {});
    assert.deepEqual(readTeamMemoryScratch(next, teamA), emptyTeamMemoryScratch());
    assert.equal(updateTeamMemoryScratch(next, teamA, s => ({ ...s, proposals: [{ kind: "note", text: "obsolete reply" }] })), next);
  }
  assert.equal(readTeamMemoryScratch(old, teamA).draft.text, "private");
});

test("acknowledging a note save clears its original text only, preserving a newer draft or changed kind", () => {
  const submitted: MemoryProposal = { kind: "glossary", text: "submitted" };
  const scratch = { ...emptyTeamMemoryScratch(), draft: submitted };
  assert.deepEqual(acknowledgeMemoryDraft(scratch, submitted).draft, { kind: "glossary", text: "" });
  for (const newer of [{ ...submitted, text: "newer" }, { ...submitted, kind: "decision" as const }]) {
    const current = { ...scratch, draft: newer };
    assert.equal(acknowledgeMemoryDraft(current, submitted), current);
  }
});

test("edit acknowledgment cannot clear a newer or different edit", () => {
  const submitted = { id: "note-A", text: "rewrite A" };
  const scratch = { ...emptyTeamMemoryScratch(), edit: submitted };
  assert.equal(acknowledgeMemoryEdit(scratch, submitted).edit, null);
  const newer = { ...scratch, edit: { ...submitted, text: "new edit" } };
  assert.equal(acknowledgeMemoryEdit(newer, submitted), newer);
  const other = { ...scratch, edit: { ...submitted, id: "different" } };
  assert.equal(acknowledgeMemoryEdit(other, submitted), other);
});

test("saving a proposal removes only its exact object, not an equivalent new distillation or other remaining result", () => {
  const first: MemoryProposal = { kind: "note", text: "same text" }, second: MemoryProposal = { ...first };
  const submitted = [first, second];
  const scratch = { ...emptyTeamMemoryScratch(), proposals: submitted };
  const afterFirst = acknowledgeMemoryProposal(scratch, submitted, 0);
  assert.equal(afterFirst.proposals.length, 1);
  assert.equal(afterFirst.proposals[0], second);
  assert.deepEqual(acknowledgeMemoryProposal(afterFirst, submitted, 1).proposals, []);
  const replacement = { ...scratch, proposals: [{ ...first }] };
  assert.equal(acknowledgeMemoryProposal(replacement, submitted, 0), replacement);
});
