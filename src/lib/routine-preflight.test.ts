import { test } from "node:test";
import assert from "node:assert/strict";
import { routinePreflight, type RoutineSetup } from "./routine-preflight.ts";

const setup: RoutineSetup = {
  seat: { name: "Morning seat", status: "ACTIVE", provider: "auto" },
  profiles: [{ name: "xai", label: "Grok", configured: false }, { name: "openai", label: "OpenAI", configured: true }, { name: "custom", label: "Other", configured: true }],
  usage: [], dailyModelCalls: 60, scheduler: "always-on",
};

const checks = (patch: Partial<RoutineSetup> = {}) => routinePreflight({ ...setup, ...patch });

test("routine setup identifies a missing or paused seat before a run", () => {
  assert.ok(checks({ seat: undefined }).some(c => c.level === "blocked" && /Choose an agent/.test(c.text)));
  assert.ok(checks({ seat: { ...setup.seat!, status: "PAUSED" } }).some(c => c.level === "blocked" && /paused/.test(c.text)));
});

test("auto uses the first configured profile, but explicit selection does not fall back", () => {
  assert.ok(checks().some(c => c.level === "info" && /OpenAI.*configured.*not tested/.test(c.text)));
  assert.ok(checks({ seat: { ...setup.seat!, provider: "xai" } }).some(c => c.level === "blocked" && /Grok.*not configured/.test(c.text)));
  assert.ok(checks({ seat: { ...setup.seat!, provider: "local" } }).some(c => c.level === "blocked" && /model provider/.test(c.text)));
  assert.ok(checks({ seat: { ...setup.seat!, provider: "unknown" } }).some(c => c.level === "blocked" && /model provider/.test(c.text)));
});

test("budget checks the chosen provider rather than the workspace aggregate", () => {
  const usage = [{ provider: "openai", calls: 60 }, { provider: "custom", calls: 100 }];
  assert.ok(checks({ usage }).some(c => c.level === "blocked" && /budget/.test(c.text)));
  assert.ok(!checks({ usage: [{ provider: "custom", calls: 100 }] }).some(c => c.level === "blocked"));
  assert.ok(!checks({ usage, dailyModelCalls: 0 }).some(c => c.level === "blocked"));
});

test("scheduler snapshots are not delivery guarantees and lack of a live clock is explicit", () => {
  assert.ok(checks({ scheduler: "degraded" }).some(c => c.level === "warning" && /clock/.test(c.text)));
  assert.ok(checks({ scheduler: "on-open" }).some(c => c.level === "warning" && /clock/.test(c.text)));
  assert.ok(checks().some(c => c.level === "info" && /clock was recently active/.test(c.text)));
  assert.ok(!checks().some(c => c.level === "blocked" || c.level === "warning"));
});

test("a configured routine always discloses its text-only limitation", () => {
  assert.ok(checks().some(c => /does not run.*tools/.test(c.text)));
  assert.ok(checks({ seat: undefined }).some(c => /does not run.*tools/.test(c.text)));
});
