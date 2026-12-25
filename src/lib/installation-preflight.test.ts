import { test } from "node:test";
import assert from "node:assert/strict";
import { installationPreflight } from "./installation-preflight.ts";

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
