import { test } from "node:test";
import assert from "node:assert/strict";
import { readQueueWorkerConfig, QueueWorkerConfigError, type QueueWorkerSetting, type QueueWorkerConfig } from "./queue-worker-config.ts";

const bounds: readonly [QueueWorkerSetting, keyof QueueWorkerConfig, number, number, number][] = [
  ["WORKER_CONCURRENCY", "concurrency", 1, 32, 1],
  ["WORKER_POLL_MS", "pollMs", 500, 600_000, 5_000],
  ["WORKER_LEASE_MS", "leaseMs", 10_000, 3_600_000, 300_000],
  ["RETENTION_EVENTS_DAYS", "retentionEventsDays", 0, 3_650, 0],
  ["RETENTION_USAGE_DAYS", "retentionUsageDays", 0, 3_650, 0],
  ["RETENTION_SWEEP_MS", "retentionSweepMs", 60_000, 604_800_000, 3_600_000],
];

test("unset and empty settings preserve previous documented defaults", () => {
  const expected = { concurrency: 1, pollMs: 5000, leaseMs: 300000, retentionEventsDays: 0, retentionUsageDays: 0, retentionSweepMs: 3600000 };
  assert.deepEqual(readQueueWorkerConfig({}), expected);
  assert.deepEqual(readQueueWorkerConfig(Object.fromEntries(bounds.map(([key]) => [key, ""]))), expected);
  assert.deepEqual(readQueueWorkerConfig(Object.fromEntries(bounds.map(([key]) => [key, "   "]))), expected);
});

test("every lower/upper boundary and documented default remains usable without clamping", () => {
  for (const [key, prop, min, max, fallback] of bounds) {
    for (const n of [min, max, fallback, Math.floor((min + max) / 2)]) {
      assert.equal(readQueueWorkerConfig({ [key]: String(n) })[prop], n);
    }
  }
  assert.deepEqual(readQueueWorkerConfig({
    WORKER_CONCURRENCY: "2", WORKER_POLL_MS: "1e3", WORKER_LEASE_MS: "60000",
    RETENTION_EVENTS_DAYS: "14", RETENTION_USAGE_DAYS: "0", RETENTION_SWEEP_MS: "86400000",
  }), { concurrency: 2, pollMs: 1000, leaseMs: 60000, retentionEventsDays: 14, retentionUsageDays: 0, retentionSweepMs: 86400000 });
});

test("explicit invalid numbers fail for each setting with no raw value in diagnostic", () => {
  for (const [key, , min, max] of bounds) {
    for (const invalid of [String(min - 1), String(max + 1), String(min + 0.5), "Infinity", "-Infinity", "NaN",
      "1e999", "9007199254740992", "invalid_value_fixture_secret"]) {
      assert.throws(() => readQueueWorkerConfig({ [key]: invalid }), (error: unknown) => {
        assert.ok(error instanceof QueueWorkerConfigError);
        assert.equal(error.setting, key);
        assert.match(error.message, new RegExp(key));
        assert.ok(error.message.includes(`from ${min} to ${max}`));
        assert.ok(!error.message.includes("invalid_value_fixture_secret"));
        return true;
      });
    }
  }
});

test("zero is a retention opt-out, not a valid worker delay/concurrency/lease", () => {
  assert.equal(readQueueWorkerConfig({ RETENTION_EVENTS_DAYS: "0", RETENTION_USAGE_DAYS: "0" }).retentionEventsDays, 0);
  for (const key of ["WORKER_CONCURRENCY", "WORKER_POLL_MS", "WORKER_LEASE_MS", "RETENTION_SWEEP_MS"] as const) {
    assert.throws(() => readQueueWorkerConfig({ [key]: "0" }), QueueWorkerConfigError);
  }
});
