import { test } from "node:test";
import assert from "node:assert/strict";
import { installationPreflight } from "./installation-preflight.ts";
import { loadProfiles, resolveForAgent } from "./model-gateway.ts";
import { QueueWorkerConfigError, readQueueWorkerConfig } from "./queue-worker-config.ts";

const states = (env: Record<string, string | undefined>) => Object.fromEntries(installationPreflight(env).checks.map(row => [row.id, row.state]));

test("empty configuration reports missing required database and never claims runtime capabilities", () => {
  const r = installationPreflight({});
  const s = states({});
  assert.equal(r.runtimeVerified, false);
  assert.equal(r.blockers, 1);
  assert.equal(s.database, "not-configured");
  assert.equal(s.model, "not-configured");
  assert.equal(s["routine-clock"], "configured-unverified");
  assert.equal(s["queue-worker"], "runtime-only");
  assert.equal(s.mcp, "runtime-only");
  assert.equal(s.channels, "runtime-only");
});

test("partial or malformed prerequisites are incomplete; explicit scheduler off is disabled", () => {
  const env = { DATABASE_URL: "not-a-url", REQUIRE_SIGNIN: "1", PROVIDERS: "custom", CREDENTIAL_ENCRYPTION_KEY: "invalid", SEARCH_PROVIDER: "brave", PUSH_VAPID_PUBLIC_KEY: "fake", TRANSCRIBE_API_KEY: "fake", AROVA_SANDBOX_PROVIDER: "unknown", SCHEDULER_WORKER: "off" };
  const s = states(env);
  for (const id of ["database", "sign-in", "model", "vault", "search", "push", "transcription", "sandbox"]) assert.equal(s[id], "incomplete", id);
  assert.equal(s["routine-clock"], "disabled");
  assert.equal(installationPreflight(env).blockers, 2);
});

test("complete local prerequisites are never advertised as verified", () => {
  const env = { DATABASE_URL: "postgres://private/example", OPENAI_API_KEY: "fake-secret", AUTH_PROVIDERS: "google", GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret", REQUIRE_SIGNIN: "1", CREDENTIAL_ENCRYPTION_KEY: "ab".repeat(32), SEARCH_PROVIDER: "brave", SEARCH_API_KEY: "fake-secret", CRON_SECRET: "fake-token", AROVA_SANDBOX_PROVIDER: "wsl", PUSH_VAPID_PUBLIC_KEY: "pub", PUSH_VAPID_PRIVATE_KEY: "private", TRANSCRIBE_BASE_URL: "https://example.invalid", TRANSCRIBE_API_KEY: "secret" };
  const r = installationPreflight(env);
  const s = states(env);
  for (const id of ["database", "model", "sign-in", "vault", "search", "outside-clock", "sandbox", "push", "transcription"]) assert.equal(s[id], "configured-unverified", id);
  assert.equal(r.runtimeVerified, false);
  assert.equal(r.blockers, 0);
});

test("syntactically malformed endpoints and disallowed local search configuration are not complete", () => {
  const env = { PROVIDERS: "my-model", MY_MODEL_BASE_URL: "bogus", MY_MODEL_MODEL: "fixture", MY_MODEL_API_KEY: "fixture", AUTH_PROVIDERS: "my-auth", MY_AUTH_ISSUER: "https://", MY_AUTH_CLIENT_ID: "fixture", MY_AUTH_CLIENT_SECRET: "fixture", TRANSCRIBE_BASE_URL: "ftp://fixture.invalid", TRANSCRIBE_API_KEY: "fixture", SEARCH_PROVIDER: "searxng", SEARCH_BASE_URL: "http://localhost:8888" };
  const s = states(env);
  assert.equal(s.model, "incomplete");
  assert.equal(s["sign-in"], "incomplete");
  assert.equal(s.transcription, "incomplete");
  assert.equal(s.search, "incomplete");
  assert.equal(states({ ...env, SEARCH_ALLOW_LOCAL: "1" }).search, "configured-unverified");
  assert.equal(states({ OPENAI_API_KEY: "   " }).model, "incomplete");
  assert.equal(states({ AROVA_SANDBOX_PROVIDER: "wsl-bwrap" }).sandbox, "configured-unverified");
});

test("the report never contains supplied environment values or provider names", () => {
  const marker = "DO_NOT_PRINT_xyz";
  const report = JSON.stringify(installationPreflight({ DATABASE_URL: marker, OPENAI_API_KEY: marker, PROVIDERS: marker, AUTH_PROVIDERS: marker, GOOGLE_CLIENT_SECRET: marker, SEARCH_BASE_URL: marker, CRON_SECRET: marker, CREDENTIAL_ENCRYPTION_KEY: marker, PUSH_VAPID_PRIVATE_KEY: marker, TRANSCRIBE_API_KEY: marker }));
  assert.ok(!report.includes(marker));
  assert.ok(!report.includes("undefined"));
});

test("the pure report does not call fetch or attempt runtime verification", () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error("unexpected runtime request"); }) as typeof fetch;
  try {
    const report = installationPreflight({ DATABASE_URL: "postgres://example.invalid/test", OPENAI_API_KEY: "fixture", AUTH_PROVIDERS: "google", GOOGLE_CLIENT_ID: "fixture", GOOGLE_CLIENT_SECRET: "fixture", SEARCH_PROVIDER: "brave", SEARCH_API_KEY: "fixture" });
    assert.equal(calls, 0);
    assert.equal(report.runtimeVerified, false);
  } finally { globalThis.fetch = original; }
});

test("enrollment checks are disabled when required sign-in is off", () => {
  const s = states({ AUTH_BOOTSTRAP_OWNER_EMAIL: "bad", AUTH_ALLOWED_SIGNIN_EMAILS: "*" });
  assert.equal(s["owner-bootstrap"], "disabled");
  assert.equal(s["operator-enroll"], "disabled");
});

test("owner bootstrap absence or malformed configuration remains a contextual warning", () => {
  const env = { DATABASE_URL: "postgres://fixture.invalid/db", REQUIRE_SIGNIN: "1", AUTH_PROVIDERS: "google", GOOGLE_CLIENT_ID: "fixture", GOOGLE_CLIENT_SECRET: "fixture" };
  for (const [value, state] of [[undefined, "not-configured"], ["not_an_address", "incomplete"], ["owner@fixture.invalid", "configured-unverified"]] as const) {
    const report = installationPreflight({ ...env, AUTH_BOOTSTRAP_OWNER_EMAIL: value });
    const owner = report.checks.find(c => c.id === "owner-bootstrap");
    assert.equal(owner?.state, state);
    assert.equal(owner?.blocker, false);
    assert.equal(report.blockers, 0, "Doctor cannot know whether an owner already exists");
    assert.match(owner?.nextCheck ?? "", /fresh or ownerless/i);
  }
});

test("operator allowlist diagnostics reveal only counts and distinguish deliberately closed enrollment", () => {
  const env = { REQUIRE_SIGNIN: "1", AUTH_BOOTSTRAP_OWNER_EMAIL: "owner@PRIVATE.invalid" };
  const inspect = (value: string) => installationPreflight({ ...env, AUTH_ALLOWED_SIGNIN_EMAILS: value });
  const closed = inspect("");
  const row = (report: ReturnType<typeof inspect>) => report.checks.find(c => c.id === "operator-enroll");
  assert.equal(row(closed)?.state, "not-configured");
  assert.match(row(closed)?.nextCheck ?? "", /intentionally closed/i);
  const allowed = inspect("alpha@PRIVATE.invalid, ALPHA@private.invalid, beta@private.invalid");
  assert.equal(row(allowed)?.state, "configured-unverified");
  assert.match(row(allowed)?.nextCheck ?? "", /2 valid unique addresses; 0 invalid entries/);
  const invalid = inspect("alpha@PRIVATE.invalid, *@private.invalid, bad_PRIVATE_TOKEN");
  assert.equal(row(invalid)?.state, "incomplete");
  assert.match(row(invalid)?.nextCheck ?? "", /1 valid unique addresses; 2 invalid entries/);
  assert.match(row(invalid)?.nextCheck ?? "", /prevent new-operator admission/);
  assert.equal(row(invalid)?.blocker, false);
  for (const report of [closed, allowed, invalid]) {
    assert.equal(report.runtimeVerified, false);
    assert.doesNotMatch(JSON.stringify(report), /private\.invalid|PRIVATE_TOKEN/i);
  }
});

test("eval gate Doctor check shares threshold validity without attempting an eval or blocking installation", () => {
  const env = { DATABASE_URL: "postgres://fixture.invalid/db" };
  for (const value of [undefined, " ", "0", "0.9", "1"]) {
    const row = installationPreflight({ ...env, EVAL_GATE_MIN_PASS: value }).checks.find(c => c.id === "eval-gate");
    assert.equal(row?.state, "configured-unverified");
    assert.equal(row?.blocker, false);
    assert.match(row?.nextCheck ?? "", /cannot verify suite coverage/);
  }
  for (const value of ["-1", "1.1", "PRIVATE_BAD_THRESHOLD"]) {
    const report = installationPreflight({ ...env, EVAL_GATE_MIN_PASS: value });
    const row = report.checks.find(c => c.id === "eval-gate");
    assert.equal(row?.state, "incomplete");
    assert.equal(row?.blocker, false);
    assert.equal(report.blockers, 0);
    assert.equal(report.runtimeVerified, false);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE_BAD_THRESHOLD/);
  }
});

test("Doctor distinguishes any complete provider from the actual Auto resolver's selected configuration", () => {
  const cases = [
    { env: {}, picked: "local", inventory: "not-configured", auto: "not-configured" },
    { env: { PROVIDERS: "private-custom", PRIVATE_CUSTOM_BASE_URL: "https://private.invalid", PRIVATE_CUSTOM_MODEL: "fixture" }, picked: "local", inventory: "incomplete", auto: "not-configured" },
    { env: { XAI_API_KEY: "fixture", XAI_BASE_URL: "PRIVATE_MALFORMED_URL", OPENAI_API_KEY: "fixture" }, picked: "xai", inventory: "configured-unverified", auto: "incomplete" },
    { env: { XAI_API_KEY: " ", OPENAI_API_KEY: "fixture" }, picked: "xai", inventory: "configured-unverified", auto: "incomplete" },
    { env: { XAI_API_KEY: "fixture", XAI_MODEL: " ", OPENAI_API_KEY: "fixture" }, picked: "xai", inventory: "configured-unverified", auto: "incomplete" },
    { env: { XAI_API_KEY: "fixture", OPENAI_API_KEY: "fixture", OPENAI_BASE_URL: "PRIVATE_MALFORMED_URL" }, picked: "xai", inventory: "configured-unverified", auto: "configured-unverified" },
    { env: { OPENAI_API_KEY: "fixture" }, picked: "openai", inventory: "configured-unverified", auto: "configured-unverified" },
    { env: { PROVIDERS: "private-custom", PRIVATE_CUSTOM_BASE_URL: "https://private.invalid", PRIVATE_CUSTOM_MODEL: "fixture", PRIVATE_CUSTOM_API_KEY: "PRIVATE_SECRET" }, picked: "private-custom", inventory: "configured-unverified", auto: "configured-unverified" },
    { env: { XAI_API_KEY: "fixture", XAI_BASE_URL: "PRIVATE_MALFORMED_URL" }, picked: "xai", inventory: "incomplete", auto: "incomplete" },
  ];
  for (const { env, picked, inventory, auto } of cases) {
    assert.equal(resolveForAgent("auto", loadProfiles(env)).name, picked);
    const report = installationPreflight({ ...env, DATABASE_URL: "postgres://fixture.invalid/db" });
    assert.equal(report.checks.find(c => c.id === "model")?.state, inventory);
    const selected = report.checks.find(c => c.id === "model-auto");
    assert.equal(selected?.state, auto, picked);
    assert.equal(selected?.blocker, false);
    assert.equal(report.blockers, 0);
    assert.equal(report.runtimeVerified, false);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE_MALFORMED_URL|PRIVATE_SECRET|private.invalid|private-custom/i);
    if (auto === "incomplete") assert.match(selected?.nextCheck ?? "", /first configured profile/);
    if (auto === "not-configured") assert.match(selected?.nextCheck ?? "", /local replies/);
  }
});

test("Doctor checks optional durable queue settings through the worker's actual numeric parser", () => {
  const env = { DATABASE_URL: "postgres://fixture.invalid/db", SCHEDULER_WORKER: "off" };
  const find = (report: ReturnType<typeof installationPreflight>) => report.checks.find(c => c.id === "queue-config");
  for (const config of [{}, { WORKER_CONCURRENCY: "32", WORKER_POLL_MS: "1e3", WORKER_LEASE_MS: "10000", RETENTION_EVENTS_DAYS: "0", RETENTION_USAGE_DAYS: "3650", RETENTION_SWEEP_MS: "604800000" }]) {
    const report = installationPreflight({ ...env, ...config });
    assert.equal(find(report)?.state, "configured-unverified");
    assert.equal(find(report)?.blocker, false);
    assert.equal(report.checks.find(c => c.id === "queue-worker")?.state, "runtime-only");
    assert.equal(report.runtimeVerified, false);
  }
  for (const key of ["WORKER_CONCURRENCY", "WORKER_POLL_MS", "WORKER_LEASE_MS", "RETENTION_EVENTS_DAYS", "RETENTION_USAGE_DAYS", "RETENTION_SWEEP_MS"] as const) {
    const supplied = { ...env, [key]: "PRIVATE_INVALID_WORKER_SETTING" };
    let expected = "";
    assert.throws(() => readQueueWorkerConfig(supplied), (error: unknown) => {
      assert.ok(error instanceof QueueWorkerConfigError);
      expected = error.message;
      return true;
    });
    const report = installationPreflight(supplied);
    const row = find(report);
    assert.equal(row?.state, "incomplete", key);
    assert.equal(row?.blocker, false, "the separate worker is optional for an app-only installation");
    assert.match(row?.nextCheck ?? "", /before starting the optional durable queue worker/i);
    assert.ok(row?.nextCheck.includes(expected), "use the parser's static setting/range diagnostic");
    assert.equal(report.blockers, 0);
    assert.equal(report.runtimeVerified, false);
    assert.equal(report.checks.find(c => c.id === "routine-clock")?.state, "disabled", "the in-process clock and durable queue worker are separate");
    assert.equal(report.checks.find(c => c.id === "queue-worker")?.state, "runtime-only");
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE_INVALID_WORKER_SETTING|fixture\.invalid/);
  }
});
