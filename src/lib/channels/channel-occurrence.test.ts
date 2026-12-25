import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { drizzle } from "drizzle-orm/pg-proxy";
import { CHANNEL_OCCURRENCE_PREFIX, channelOccurrenceKeys, channelReceipt } from "./channel-occurrence.ts";

test("occurrence identity is scoped and preserves the legacy lookup without truncating new opaque keys", () => {
  const k = (w: string, c: string, t: string, key: string | null) => channelOccurrenceKeys(w, c, "fixture-token", t, key);
  assert.equal(k("w", "c", "one", "repeat").scoped, k("w", "c", "two", "repeat").scoped);
  assert.notEqual(k("w", "a", "one", "repeat").scoped, k("w", "b", "one", "repeat").scoped);
  assert.notEqual(k("a", "c", "one", "repeat").scoped, k("b", "c", "one", "repeat").scoped);
  assert.notEqual(k("w", "c", "one", null).scoped, k("w", "c", "one", "one").scoped);
  const long = "a".repeat(200);
  assert.equal(k("w", "c", "one", long + "a").legacy, long);
  assert.notEqual(k("w", "c", "one", long + "a").scoped, k("w", "c", "one", long + "b").scoped);
  assert.ok(k("w", "c", "one", "repeat").scoped.startsWith(CHANNEL_OCCURRENCE_PREFIX));
  assert.doesNotMatch(k("w", "c", "one", "repeat").scoped, /fixture-token|repeat/);
});

test("a retry returns only one matching inbound receipt; unlinked or ambiguous history remains unresolved", async () => {
  const keys = channelOccurrenceKeys("workspace", "alpha", "fixture-token", "brief", "legacy");
  let candidates: unknown[][] = [], receipts: unknown[][] = [], expectedEvent = "inbound";
  let reads = 0;
  const database = drizzle(async (sql, params) => {
    if (sql.includes('from "runs"')) {
      assert.match(sql, /select "id", "idempotency_key" from/);
      assert.deepEqual(params.slice(0, 3), ["workspace", keys.scoped, keys.legacy]);
      return { rows: candidates };
    }
    assert.match(sql, /from "channel_deliveries"/);
    for (const name of ["workspace_id", "channel_id", "run_id", "event", "direction"]) assert.ok(sql.includes('"channel_deliveries"."' + name + '" = '));
    assert.deepEqual(params.slice(0, 5), ["workspace", "alpha", "run", expectedEvent, "in"]);
    reads++;
    return { rows: receipts };
  });
  const check = () => channelReceipt(database as unknown as Parameters<typeof channelReceipt>[0], "workspace", "alpha", keys);
  assert.deepEqual(await check(), { kind: "new" });
  assert.equal(reads, 0);
  candidates = [["run", "legacy"]];
  assert.deepEqual(await check(), { kind: "unconfirmed" });
  receipts = [["FAILED", "recorded failure"]];
  assert.deepEqual(await check(), { kind: "recorded", receipt: { runId: "run", status: "FAILED", summary: "recorded failure" } });
  receipts.push(["COMPLETED", "conflicting history"]);
  assert.deepEqual(await check(), { kind: "unconfirmed" });
  candidates = [["old", "legacy"], ["run", keys.scoped]]; expectedEvent = "inbound.v2";
  receipts = [["COMPLETED", "recorded answer"]];
  assert.deepEqual(await check(), { kind: "recorded", receipt: { runId: "run", status: "COMPLETED", summary: "recorded answer" } });
});

test("a raced reserved occurrence stops at the real brief insertion fence", async () => {
  const fixture = { inserts: 0, reads: 0 };
  const global = globalThis as typeof globalThis & { __briefFence?: typeof fixture };
  global.__briefFence = fixture;
  const stub = (s: string) => "data:text/javascript;base64," + Buffer.from(s).toString("base64");
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === "@/db") return { url: stub("export const db={insert(){globalThis.__briefFence.inserts++;return {values(){return {onConflictDoNothing(){return {returning:async()=>[]}}}}}}, select(){globalThis.__briefFence.reads++;throw Error('unexpected detail read')}}"), shortCircuit: true };
    if (specifier === "@/lib/versions-drizzle") return { url: stub("export const ensureAgentVersion=async()=>null"), shortCircuit: true };
    if (specifier === "next/headers") return next("next/headers.js", context);
    if (specifier === "next/server") return next("next/server.js", context);
    if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../../", import.meta.url)).href, shortCircuit: true };
    return next(specifier, context);
  } });
  try {
    const { runBrief } = await import("../brief-runner.ts");
    const team = { id: "fixture", name: "Fixture" } as Parameters<typeof runBrief>[1];
    const lead = { id: "lead" } as Parameters<typeof runBrief>[2];
    const result = await runBrief("workspace", team, lead, "fixture", () => {}, () => false, "trigger", undefined, CHANNEL_OCCURRENCE_PREFIX + "fixture");
    assert.equal(result.runId, ""); assert.equal(result.status, "UNKNOWN");
    assert.deepEqual(fixture, { inserts: 1, reads: 0 });
  } finally { hooks.deregister(); delete global.__briefFence; }
});
