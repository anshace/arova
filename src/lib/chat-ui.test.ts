import { test } from "node:test";
import assert from "node:assert/strict";
import { earlierPage, HISTORY_PAGE_SIZE, mergeEarlierMessages, submitComposerOnEnter } from "./chat-ui.ts";

test("the history page looks ahead, and reverses only the rows being returned", () => {
  const rows = Array.from({ length: HISTORY_PAGE_SIZE + 1 }, (_, i) => i);
  const page = earlierPage(rows);
  assert.equal(page.earlierHasMore, true);
  assert.deepEqual(page.earlier, rows.slice(0, HISTORY_PAGE_SIZE).reverse());
  assert.equal(earlierPage(rows.slice(1)).earlierHasMore, false, "last full page has no more rows");
  assert.deepEqual(earlierPage([3, 2, 1]), { earlier: [1, 2, 3], earlierHasMore: false });
  assert.deepEqual(earlierPage([]), { earlier: [], earlierHasMore: false });
});

test("two earlier pages retain recent and intermediate history, deduplicated by row id", () => {
  const row = (id: string) => ({ id, text: id });
  const latest = [row("d"), row("e")];
  const first = mergeEarlierMessages(latest, [row("b"), row("c"), { id: "d", text: "overlap" }]);
  const second = mergeEarlierMessages(first, [row("a"), row("a"), row("b")]);
  assert.deepEqual(second.map(r => r.id), ["a", "b", "c", "d", "e"]);
  assert.equal(second.find(r => r.id === "d")?.text, "d", "newer copy wins");
  assert.deepEqual(latest, [row("d"), row("e")], "current state is not mutated");
});

test("both composers must send only a plain, non-composing Enter", () => {
  function key(overrides: { key?: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number } = {}) {
    let sent = 0, prevented = 0;
    submitComposerOnEnter({
      key: overrides.key ?? "Enter", shiftKey: overrides.shiftKey ?? false,
      nativeEvent: { isComposing: overrides.isComposing ?? false, keyCode: overrides.keyCode ?? 13 },
      currentTarget: { form: { requestSubmit: () => { sent++; } } },
      preventDefault: () => { prevented++; },
    });
    return { sent, prevented };
  }
  assert.deepEqual(key(), { sent: 1, prevented: 1 });
  for (const ignored of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { key: "Escape" }]) {
    assert.deepEqual(key(ignored), { sent: 0, prevented: 0 });
  }
});
