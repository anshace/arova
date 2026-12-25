import { test } from "node:test";
import assert from "node:assert/strict";
import { retentionFormValues, parseRetentionForm, retentionOverrideColumns, retentionOverrideLabel, type RetentionOverrides } from "./retention-policy.ts";

test("UI round-trip preserves explicit zero rather than inheriting retention", () => {
  const cases: RetentionOverrides[] = [
    { eventsDays: 0, usageDays: null }, { eventsDays: null, usageDays: 0 },
    { eventsDays: 0, usageDays: 0 }, { eventsDays: null, usageDays: null },
    { eventsDays: 30, usageDays: 0 }, { eventsDays: 3650, usageDays: 1 },
  ];
  for (const value of cases) {
    const form = retentionFormValues(value.eventsDays, value.usageDays);
    assert.equal(form.events, value.eventsDays === null ? "" : String(value.eventsDays));
    assert.equal(form.usage, value.usageDays === null ? "" : String(value.usageDays));
    const parsed = parseRetentionForm(form);
    assert.deepEqual(parsed, { ok: true, value });
    assert.ok(parsed.ok);
    // The JSON action payload and database columns must preserve 0 and null independently.
    assert.deepEqual(JSON.parse(JSON.stringify(parsed.value)), value);
    assert.deepEqual(retentionOverrideColumns(parsed.value), {
      retentionEventsDays: value.eventsDays, retentionUsageDays: value.usageDays,
    });
  }
});

test("blank intentionally inherits, while only explicit zero opts out", () => {
  assert.deepEqual(parseRetentionForm({ events: "  ", usage: "0" }), {
    ok: true, value: { eventsDays: null, usageDays: 0 },
  });
  assert.equal(retentionOverrideLabel(null), "deployment default");
  assert.equal(retentionOverrideLabel(0), "keep forever");
  assert.equal(retentionOverrideLabel(14), "14d");
});

test("invalid numbers do not become an inherited (potentially deleting) retention policy", () => {
  for (const invalid of ["not a number", "-1", "1.5", "3651", "NaN", "Infinity", "1e40"]) {
    assert.equal(parseRetentionForm({ events: invalid, usage: "0" }).ok, false);
    assert.equal(parseRetentionForm({ events: "0", usage: invalid }).ok, false);
  }
});
