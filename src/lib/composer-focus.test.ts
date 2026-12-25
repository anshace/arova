import { test } from "node:test";
import assert from "node:assert/strict";
import { composerFocusHandoff, type ComposerFocusState } from "./composer-focus.ts";

const state: ComposerFocusState = { wasRunning: false, running: true, submitted: true, disabled: false, ownedFocus: true, documentFocused: true, location: "document" };

test("focus lost from a focused submitted action returns to the running action", () => {
  assert.equal(composerFocusHandoff(state), "action");
  assert.equal(composerFocusHandoff({ ...state, location: "action" }), null);
  assert.equal(composerFocusHandoff({ ...state, submitted: false }), null);
});

test("completion returns a previously focused Stop to the editable composer", () => {
  for (const location of ["action", "document"] as const) {
    assert.equal(composerFocusHandoff({ ...state, wasRunning: true, running: false, location }), "composer");
  }
  assert.equal(composerFocusHandoff({ ...state, running: false, disabled: true }), "composer");
});

test("textarea, navigation, attachment focus, pointer release and background tabs are never overridden", () => {
  const settled = { ...state, wasRunning: true, running: false };
  assert.equal(composerFocusHandoff({ ...settled, location: "other" }), null);
  assert.equal(composerFocusHandoff({ ...settled, ownedFocus: false }), null);
  assert.equal(composerFocusHandoff({ ...settled, documentFocused: false }), null);
  assert.equal(composerFocusHandoff({ ...state, ownedFocus: false }), null);
});

test("an unrelated disabled action is not mistaken for a completed submission", () => {
  assert.equal(composerFocusHandoff({ ...state, running: false, wasRunning: false, submitted: false, disabled: true }), null);
  assert.equal(composerFocusHandoff({ ...state, running: false, wasRunning: false, disabled: false }), null);
});
