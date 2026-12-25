import { test } from "node:test";
import assert from "node:assert/strict";
import { wrapDialogTab } from "./dialog-focus.ts";

test("modal Tab wraps at either boundary and allows the browser to move inside", () => {
  assert.equal(wrapDialogTab(2, 3, false), 0);
  assert.equal(wrapDialogTab(0, 3, true), 2);
  assert.equal(wrapDialogTab(1, 3, false), null);
  assert.equal(wrapDialogTab(1, 3, true), null);
  assert.equal(wrapDialogTab(0, 1, false), 0);
  assert.equal(wrapDialogTab(0, 1, true), 0);
});

test("modal focus cannot escape when the active element or available controls change", () => {
  assert.equal(wrapDialogTab(-1, 3, false), 0);
  assert.equal(wrapDialogTab(-1, 3, true), 2);
  assert.equal(wrapDialogTab(3, 3, false), 0);
  assert.equal(wrapDialogTab(-1, 0, false), -1);
  assert.equal(wrapDialogTab(0, 0, true), -1);
});
