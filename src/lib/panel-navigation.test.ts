import { test } from "node:test";
import assert from "node:assert/strict";
import { COMPACT_PANEL_WIDTH, isCompactPanelWidth, sectionPanelVisible } from "./panel-navigation.ts";

test("compact drawer visibility matches the CSS breakpoint, independent of desktop collapse", () => {
  assert.equal(COMPACT_PANEL_WIDTH, 860);
  assert.equal(isCompactPanelWidth(860), true);
  assert.equal(isCompactPanelWidth(861), false);
  assert.equal(sectionPanelVisible(true, true, false), false);
  assert.equal(sectionPanelVisible(true, false, true), true);
  assert.equal(sectionPanelVisible(false, true, false), true);
  assert.equal(sectionPanelVisible(false, false, true), false);
});
