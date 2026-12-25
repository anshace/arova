import { test } from "node:test";
import assert from "node:assert/strict";
import { teamBriefReadiness } from "./brief-readiness.ts";
import { resolveForAgent, type ProviderProfile } from "./model-gateway.ts";

const lead = { name: "Fixture lead", provider: "auto", status: "ACTIVE" };
const profile = (name: string, configured: boolean): ProviderProfile => ({
  name, label: `Fixture ${name}`, model: "test-model", configured, builtIn: false,
  maxContextTokens: 8192, base: "https://example.invalid/v1", vision: false
});
const profiles = [profile("not-ready", false), profile("ready-first", true), profile("ready-second", true)];

test("Auto chooses the exact first configured vendor and explicit configured choice stays pinned", () => {
  for (const name of ["auto", "ready-second"]) {
    const readiness = teamBriefReadiness({ ...lead, provider: name }, profiles);
    assert.equal(readiness.ready, true);
    assert.equal(readiness.profile?.name, resolveForAgent(name, profiles).name);
  }
});

test("an explicit unconfigured provider does not borrow another configured vendor", () => {
  const readiness = teamBriefReadiness({ ...lead, provider: "not-ready" }, profiles);
  assert.equal(readiness.ready, false);
  assert.equal(readiness.kind, "unconfigured");
  assert.equal(readiness.profile?.name, "not-ready");
  assert.match(readiness.reason ?? "", /Fixture not-ready.*not configured/);
});

test("Local and unknown choices resolve to the server's unusable Local fallback despite other configured providers", () => {
  for (const [name, kind] of [["local", "local"], ["removed-provider", "unknown"]]) {
    const readiness = teamBriefReadiness({ ...lead, provider: name }, profiles);
    assert.equal(resolveForAgent(name, profiles).name, "local");
    assert.equal(readiness.ready, false);
    assert.equal(readiness.profile, null);
    assert.equal(readiness.kind, kind);
    assert.match(readiness.reason ?? "", /Local/);
  }
});

test("Auto without a configured provider is blocked and identifies server setup", () => {
  const missing = [profile("not-ready", false)];
  for (const candidates of [[], missing]) {
    const readiness = teamBriefReadiness(lead, candidates);
    assert.equal(resolveForAgent("auto", candidates).name, "local");
    assert.equal(readiness.ready, false);
    assert.equal(readiness.kind, "no-provider");
    assert.match(readiness.reason ?? "", /No model provider is configured/);
  }
});

test("paused and absent lead are blocked independently of profile availability", () => {
  const paused = teamBriefReadiness({ ...lead, status: "PAUSED" }, profiles);
  assert.equal(paused.ready, false);
  assert.equal(paused.kind, "paused");
  assert.match(paused.reason ?? "", /Fixture lead is paused/);
  assert.equal(teamBriefReadiness(null, profiles).kind, "no-lead");
});
