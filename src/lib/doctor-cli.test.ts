import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DoctorReport } from "./installation-preflight.ts";

const script = fileURLToPath(new URL("../../scripts/doctor.ts", import.meta.url));
const baseEnv = process.platform === "win32" && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
const run = (env: Record<string, string>, args = ["--env-only", "--json"], cwd = tmpdir()) => spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", script, ...args], { cwd, env: { ...baseEnv, ...env, NODE_ENV: "test" }, encoding: "utf8", timeout: 30_000 });
const reportOf = (r: ReturnType<typeof run>): DoctorReport => {
  assert.equal(r.stderr, "");
  return JSON.parse(r.stdout) as DoctorReport;
};

test("actual CLI reports empty process env as a configuration blocker, with no runtime checks", () => {
  const r = run({});
  assert.equal(r.status, 1);
  const report = reportOf(r);
  assert.equal(report.blockers, 1);
  assert.equal(report.runtimeVerified, false);
});

test("actual CLI accepts complete synthetic prerequisites without calling their endpoints", () => {
  const marker = "arova_secret_fixture";
  const env = { DATABASE_URL: `postgres://fixture:${marker}@127.0.0.1:1/test`, OPENAI_API_KEY: marker, OPENAI_BASE_URL: "http://127.0.0.1:1", AUTH_PROVIDERS: "fixture_auth", FIXTURE_AUTH_CLIENT_ID: marker, FIXTURE_AUTH_CLIENT_SECRET: marker, FIXTURE_AUTH_ISSUER: "https://fixture.invalid", REQUIRE_SIGNIN: "1", CREDENTIAL_ENCRYPTION_KEY: "ab".repeat(32), SEARCH_PROVIDER: "brave", SEARCH_API_KEY: marker, TRANSCRIBE_API_KEY: marker, TRANSCRIBE_BASE_URL: "https://fixture.invalid" };
  const r = run(env);
  assert.equal(r.status, 0);
  const report = reportOf(r);
  assert.equal(report.blockers, 0);
  assert.equal(report.runtimeVerified, false);
  assert.ok(!r.stdout.includes(marker) && !r.stdout.includes("127.0.0.1") && !r.stdout.includes("fixture.invalid") && !r.stdout.includes("fixture_auth"));
  const plain = run(env, ["--env-only"]);
  assert.equal(plain.status, 0);
  assert.match(plain.stdout, /configured-unverified/);
  assert.doesNotMatch(plain.stdout, /arova_secret_fixture|fixture\.invalid|127\.0\.0\.1/);
});

test("actual CLI marks malformed config without printing malformed values", () => {
  const marker = "malformed_PRIVATE_VALUE";
  const r = run({ DATABASE_URL: marker, REQUIRE_SIGNIN: "1", CREDENTIAL_ENCRYPTION_KEY: marker, SEARCH_PROVIDER: marker });
  assert.equal(r.status, 1);
  const report = reportOf(r);
  assert.equal(report.blockers, 2);
  assert.equal(report.checks.find(c => c.id === "vault")?.state, "incomplete");
  assert.ok(!r.stdout.includes(marker));
});

test("actual CLI applies process > .env.local > .env precedence using only synthetic fixtures", () => {
  const dir = mkdtempSync(join(tmpdir(), "arova-doctor-fixture-"));
  try {
    const originalEnv = "DATABASE_URL=postgres://example.invalid/db\nREQUIRE_SIGNIN=1\n";
    const originalLocal = "REQUIRE_SIGNIN=0\nOPENAI_API_KEY=DO_NOT_PRINT_ENV_FILE\n";
    writeFileSync(join(dir, ".env"), originalEnv);
    writeFileSync(join(dir, ".env.local"), originalLocal);
    const file = run({}, ["--json"], dir);
    assert.equal(file.status, 0);
    assert.equal(reportOf(file).checks.find(c => c.id === "model")?.state, "configured-unverified");
    assert.ok(!file.stdout.includes("DO_NOT_PRINT_ENV_FILE"));
    const override = run({ DATABASE_URL: "BAD_VALUE" }, ["--json"], dir);
    assert.equal(override.status, 1);
    assert.ok(!override.stdout.includes("BAD_VALUE"));
    assert.equal(readFileSync(join(dir, ".env"), "utf8"), originalEnv);
    assert.equal(readFileSync(join(dir, ".env.local"), "utf8"), originalLocal);
    assert.deepEqual(readdirSync(dir).sort(), [".env", ".env.local"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("unknown CLI options are refused without echoing values; help reads no configuration", () => {
  const r = run({}, ["--unknown-secret-token"]);
  assert.equal(r.status, 2);
  assert.doesNotMatch(r.stderr, /unknown-secret-token/);
  const h = run({}, ["--help"]);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /configuration only/i);
});

test("unreadable environment file is reported without raw errors or automatic fixes", () => {
  const dir = mkdtempSync(join(tmpdir(), "arova-doctor-fixture-"));
  try {
    mkdirSync(join(dir, ".env.local"));
    const r = run({}, ["--json"], dir);
    assert.equal(r.status, 2);
    assert.equal(r.stderr.trim(), "Could not read .env.local.");
    assert.equal(r.stdout, "");
    assert.deepEqual(readdirSync(dir), [".env.local"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("actual CLI checks enrollment without printing configured addresses or blocking existing owners", () => {
  const env = { DATABASE_URL: "postgres://fixture.invalid/db", REQUIRE_SIGNIN: "1", AUTH_PROVIDERS: "google", GOOGLE_CLIENT_ID: "fixture", GOOGLE_CLIENT_SECRET: "fixture" };
  for (const enrollment of [
    {},
    { AUTH_BOOTSTRAP_OWNER_EMAIL: "owner@PRIVATE.invalid", AUTH_ALLOWED_SIGNIN_EMAILS: "operator@PRIVATE.invalid, *_PRIVATE_TOKEN" },
  ]) {
    const values: Record<string, string> = { ...env };
    for (const [name, value] of Object.entries(enrollment)) if (value !== undefined) values[name] = value;
    for (const args of [["--env-only", "--json"], ["--env-only"]]) {
      const result = run(values, args);
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      assert.match(result.stdout, /owner-bootstrap/);
      assert.match(result.stdout, /operator-enroll/);
      assert.doesNotMatch(result.stdout, /private\.invalid|PRIVATE_TOKEN/i);
      if (args.includes("--json")) {
        const report = reportOf(result);
        assert.equal(report.runtimeVerified, false);
        assert.equal(report.blockers, 0);
      }
    }
  }
});

test("actual Doctor CLI reports invalid eval threshold without echoing it or running evals", () => {
  const env = { DATABASE_URL: "postgres://fixture.invalid/db", EVAL_GATE_MIN_PASS: "PRIVATE_EVAL_SETTING" };
  const result = run(env);
  assert.equal(result.status, 0);
  const row = reportOf(result).checks.find(c => c.id === "eval-gate");
  assert.equal(row?.state, "incomplete");
  assert.equal(row?.blocker, false);
  assert.doesNotMatch(result.stdout, /PRIVATE_EVAL_SETTING|fixture\.invalid/);
  const valid = run({ ...env, EVAL_GATE_MIN_PASS: "0" });
  assert.equal(valid.status, 0);
  assert.equal(reportOf(valid).checks.find(c => c.id === "eval-gate")?.state, "configured-unverified");
});

test("actual Doctor CLI reports malformed preferred Auto profile without exposing it or calling providers", () => {
  const env = { DATABASE_URL: "postgres://fixture.invalid/db", XAI_API_KEY: "PRIVATE_PREFERRED_KEY", XAI_BASE_URL: "PRIVATE_MALFORMED_URL", OPENAI_API_KEY: "PRIVATE_OTHER_KEY" };
  const result = run(env);
  assert.equal(result.status, 0);
  const report = reportOf(result);
  assert.equal(report.checks.find(c => c.id === "model")?.state, "configured-unverified");
  assert.equal(report.checks.find(c => c.id === "model-auto")?.state, "incomplete");
  assert.equal(report.blockers, 0);
  assert.equal(report.runtimeVerified, false);
  assert.doesNotMatch(result.stdout, /PRIVATE_PREFERRED_KEY|PRIVATE_MALFORMED_URL|PRIVATE_OTHER_KEY|fixture\.invalid/);
  const plain = run(env, ["--env-only"]);
  assert.equal(plain.status, 0);
  assert.equal(plain.stderr, "");
  assert.match(plain.stdout, /model-auto\s+incomplete/);
  assert.doesNotMatch(plain.stdout, /PRIVATE_PREFERRED_KEY|PRIVATE_MALFORMED_URL|PRIVATE_OTHER_KEY|fixture\.invalid/);
});

test("actual Doctor CLI reports invalid optional queue configuration in JSON and human output without values", () => {
  const env = { DATABASE_URL: "postgres://fixture.invalid/db", SCHEDULER_WORKER: "off", WORKER_CONCURRENCY: "PRIVATE_WORKER_MARKER" };
  const result = run(env);
  assert.equal(result.status, 0, "worker startup is optional; this is not a required web configuration blocker");
  const report = reportOf(result);
  const row = report.checks.find(c => c.id === "queue-config");
  assert.equal(row?.state, "incomplete");
  assert.equal(row?.blocker, false);
  assert.match(row?.nextCheck ?? "", /WORKER_CONCURRENCY must be a whole number from 1 to 32/);
  assert.equal(report.checks.find(c => c.id === "queue-worker")?.state, "runtime-only");
  assert.equal(report.runtimeVerified, false);
  assert.doesNotMatch(result.stdout, /PRIVATE_WORKER_MARKER|fixture\.invalid/);
  const plain = run(env, ["--env-only"]);
  assert.equal(plain.status, 0);
  assert.match(plain.stdout, /queue-config\s+incomplete/);
  assert.doesNotMatch(plain.stdout, /PRIVATE_WORKER_MARKER|fixture\.invalid/);
  const valid = run({ ...env, WORKER_CONCURRENCY: "2" });
  assert.equal(valid.status, 0);
  assert.equal(reportOf(valid).checks.find(c => c.id === "queue-config")?.state, "configured-unverified");
});
