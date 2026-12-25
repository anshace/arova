import { test } from "node:test";
import assert from "node:assert/strict";
import { radioNavigationIndex } from "./radio-navigation.ts";

test("radio navigation selects adjacent options and wraps both directions", () => {
  for (const key of ["ArrowRight", "ArrowDown"]) {
    assert.equal(radioNavigationIndex(key, 1, 5), 2);
    assert.equal(radioNavigationIndex(key, 4, 5), 0);
  }
  for (const key of ["ArrowLeft", "ArrowUp"]) {
    assert.equal(radioNavigationIndex(key, 3, 5), 2);
    assert.equal(radioNavigationIndex(key, 0, 5), 4);
  }
});

test("Home and End move to extremes; single-option groups stay selected", () => {
  assert.equal(radioNavigationIndex("Home", 3, 5), 0);
  assert.equal(radioNavigationIndex("End", 2, 5), 4);
  assert.equal(radioNavigationIndex("ArrowRight", 0, 1), 0);
  assert.equal(radioNavigationIndex("ArrowUp", 0, 1), 0);
});

test("Tab, Escape, activation and invalid groups are not intercepted", () => {
  for (const key of ["Tab", "Escape", " ", "Enter", "k"]) assert.equal(radioNavigationIndex(key, 1, 5), null);
  for (const [index, count] of [[0, 0], [-1, 5], [5, 5], [0.2, 5], [0, 1.5]]) assert.equal(radioNavigationIndex("ArrowRight", index, count), null);
});
