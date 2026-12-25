import { registerHooks } from "node:module";
import { buildRestorePlan } from "./restore-plan.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { diagnosticMarker, portableDeliveryEvent, portableWatchAttention } from "./export-diagnostics.ts";

test("exported delivery and watch diagnostics retain the outcome, not the upstream content", () => {
  const privateValue = "synthetic-private-only";
  const at = new Date("2026-01-01T00:00:00Z");
  assert.equal(diagnosticMarker(null), null);
  assert.notEqual(diagnosticMarker(privateValue), privateValue);
  for (const [detail, expected] of [
    ["delivery to fixture failed: " + privateValue, /failed/i],
    ["delivered to " + privateValue, /delivered/i],
    ["unknown " + privateValue, /outcome unavailable/i],
  ] as const) {
    const input = { type: "digest.sent", detail, createdAt: at };
    const out = portableDeliveryEvent(input);
    assert.equal(out.createdAt, at);
    assert.match(out.detail, expected);
    assert.doesNotMatch(out.detail, /synthetic-private-only/);
    assert.equal(input.detail, detail);
  }
  const input = { kind: "system", severity: "urgent", body: "failure: " + privateValue, evidence: { watchId: "watch-id", jobId: "job-id", error: privateValue, url: "https://fixture.invalid/" + privateValue }, createdAt: at };
  const out = portableWatchAttention(input);
  assert.doesNotMatch(JSON.stringify(out), /synthetic-private-only/);
  assert.match(out.body, /failed/i);
  assert.equal(out.severity, "urgent");
  assert.equal(out.createdAt, at);
  assert.equal(out.evidence.watchId, "watch-id");
  assert.equal(input.evidence.error, privateValue);
  const nonDiagnostic = { kind: "watch_change", body: "page changed", evidence: { excerpt: "historical observation" } };
  assert.deepEqual(portableWatchAttention(nonDiagnostic), nonDiagnostic);
  const otherEvent = { type: "watch.paused", detail: "operator paused" };
  assert.deepEqual(portableDeliveryEvent(otherEvent), otherEvent);
});

test("audit and full export handlers omit explicit diagnostics, and the full snapshot still restores", async () => {
  const secret = "private-synthetic-diagnostic";
  const id = "10000000-0000-4000-8000-000000000001";
  const data: Record<string, unknown[]> = {
    channels: [{ name: "fixture", kind: "webhook", target: "https://example.invalid/fixture", delivered: 2, failed: 1, lastStatus: "REFUSED", lastError: secret }],
    events: [{ type: "digest.sent", detail: "delivery to channel failed: " + secret }],
    watches: [{ id, title: "Watch", url: "https://example.invalid", lastError: secret, failStreak: 3, enabled: false }],
    attention_items: [{ kind: "system", body: "error: " + secret, evidence: { watchId: id, error: secret } }],
  };
  const global = globalThis as typeof globalThis & { __exportData?: typeof data };
  global.__exportData = data;
  const stub = (s: string) => "data:text/javascript;base64," + Buffer.from(s).toString("base64");
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === "@/db") return { url: stub(`export const db={select(){return {from(table){let rows=globalThis.__exportData[table[Symbol.for("drizzle:Name")]]??[];return {where(){return this},orderBy(){return this},limit(){return this},then(a,b){return Promise.resolve(rows).then(a,b)}}}}}}`), shortCircuit: true };
    if (specifier === "@/lib/workspace-access") return { url: stub('export const authorizeWorkspace=async()=>({ok:true,workspaceId:"fixture",workspace:{id:"fixture",name:"Demo",timezone:"UTC"}})'), shortCircuit: true };
    if (specifier === "next/server") return next("next/server.js", context);
    if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../", import.meta.url)).href, shortCircuit: true };
    return next(specifier, context);
  } });
  try {
    const { GET } = await import("../app/api/export/route.ts");
    for (const mode of ["audit", "full"]) {
      const res = await GET(new Request("http://localhost/api/export?mode=" + mode));
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.ok(!text.includes(secret));
      const json = JSON.parse(text);
      assert.equal(json.channels[0].lastStatus, "REFUSED");
      assert.equal(json.channels[0].failed, 1);
      assert.match(json.events[0].detail, /failed/);
      if (mode === "full") {
        assert.equal(json.watches[0].failStreak, 3);
        assert.match(json.attentionItems[0].body, /failed/);
        assert.equal(buildRestorePlan(json).watches[0].enabled, false);
      }
    }
  } finally { hooks.deregister(); delete global.__exportData; }
});
