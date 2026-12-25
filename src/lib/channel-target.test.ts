import { test } from "node:test";
import assert from "node:assert/strict";
import { openWebhookTarget, redactStoredChannelTarget, sealWebhookTarget } from "./channel-target.ts";

const KEY = "a".repeat(64);
const OTHER = "b".repeat(64);
const URL_FIXTURE = "https://hooks.example.invalid/private-fixture/path?fixture=token";

test("webhook destination round trips through an authenticated envelope without storing the URL", () => {
  const stored = sealWebhookTarget(URL_FIXTURE, KEY, true);
  assert.ok(stored.startsWith("arova-webhook-v1:"));
  assert.ok(!stored.includes("private-fixture") && !stored.includes("fixture=token"));
  assert.deepEqual(openWebhookTarget(stored, KEY), { ok: true, target: URL_FIXTURE });
  assert.notEqual(sealWebhookTarget(URL_FIXTURE, KEY, true), stored, "a fresh IV is used each time");
});

test("the host-only display metadata requires no key and cannot reveal ciphertext or full URL", () => {
  const stored = sealWebhookTarget(URL_FIXTURE, KEY, false);
  assert.equal(redactStoredChannelTarget(stored), "hooks.example.invalid/…");
  const root = sealWebhookTarget("https://hooks.example.invalid/?fixture=token", KEY, true);
  assert.equal(redactStoredChannelTarget(root), "hooks.example.invalid");
  assert.equal(redactStoredChannelTarget(URL_FIXTURE), "hooks.example.invalid/…", "legacy redaction is unchanged");
});

test("wrong or missing vault keys and malformed encrypted destinations fail closed", () => {
  const stored = sealWebhookTarget(URL_FIXTURE, KEY, true);
  for (const key of [undefined, "", "invalid", OTHER]) {
    const opened = openWebhookTarget(stored, key);
    assert.equal(opened.ok, false);
    if (!opened.ok) {
      assert.match(opened.error, /CREDENTIAL_ENCRYPTION_KEY/);
      assert.ok(!opened.error.includes("private-fixture") && !opened.error.includes(stored));
    }
  }
  assert.equal(openWebhookTarget("arova-webhook-v1:bad", KEY).ok, false);
  assert.equal(redactStoredChannelTarget("arova-webhook-v1:bad"), "invalid encrypted target");
});

test("tampered host metadata does not reveal a credential or authorize delivery", () => {
  const stored = sealWebhookTarget(URL_FIXTURE, KEY, true);
  const changedHost = stored.replace("hooks.example.invalid", "other.example.invalid");
  assert.equal(openWebhookTarget(changedHost, KEY).ok, false);
  const malicious = stored.replace("hooks.example.invalid", encodeURIComponent("hooks.example.invalid/private-credential?token=x"));
  assert.equal(redactStoredChannelTarget(malicious), "invalid encrypted target");
  assert.equal(openWebhookTarget(malicious, KEY).ok, false);
});

test("a valid vault key encrypts both demo and required-sign-in writes; missing keys preserve only demo behavior", () => {
  assert.ok(sealWebhookTarget(URL_FIXTURE, KEY, false).startsWith("arova-webhook-v1:"));
  assert.ok(sealWebhookTarget(URL_FIXTURE, KEY, true).startsWith("arova-webhook-v1:"));
  assert.equal(sealWebhookTarget(URL_FIXTURE, undefined, false), URL_FIXTURE);
  assert.throws(() => sealWebhookTarget(URL_FIXTURE, undefined, true), /CREDENTIAL_ENCRYPTION_KEY/);
  assert.throws(() => sealWebhookTarget(URL_FIXTURE, "malformed", false), /CREDENTIAL_ENCRYPTION_KEY/);
  assert.deepEqual(openWebhookTarget(URL_FIXTURE, undefined), { ok: true, target: URL_FIXTURE }, "legacy rows remain usable without silently claiming they're encrypted");
});
