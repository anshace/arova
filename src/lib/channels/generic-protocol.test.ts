import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { channelOccurrenceKeys } from "./channel-occurrence.ts";
import { getTableName, type Table } from "drizzle-orm";

test("generic channel remains synchronous, including failure and stored-result replay", { timeout: 10_000 }, async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const rows: Record<string, Record<string, unknown>[]> = {
    channels: [{ id: "channel", name: "Fixture channel", enabled: true, workspaceId: "workspace", teamId: "team" }],
    teams: [{ id: "team", name: "Fixture team", leadAgentId: "lead" }],
    agents: [{ id: "lead", name: "Fixture lead", status: "ACTIVE", managerId: null }],
    runs: [], channel_deliveries: [],
  };
  let calls = 0, cooldown = true, outcome = "COMPLETED";
  const inserts: string[] = [];
  const db = {
    select: () => ({ from: (table: Table) => ({ where: () => ({
      limit: async () => rows[getTableName(table)] ?? [], orderBy: async () => rows[getTableName(table)] ?? [],
    }) }) }),
    update: () => ({ set: () => ({ where: () => ({ returning: async () => cooldown ? [{ id: "channel" }] : [] }) }) }),
    insert: (table: Table) => ({ values: async () => { inserts.push(getTableName(table)); } }),
  };
  const runBrief = async () => { calls++; entered.resolve(); await release.promise;
    return { runId: "fixture-run", status: outcome, summary: "recorded outcome" }; };
  const obj = globalThis as typeof globalThis & { __genericChannelContract?: { db: typeof db; runBrief: typeof runBrief } };
  obj.__genericChannelContract = { db, runBrief };
  const stub = (s: string) => "data:text/javascript;base64," + Buffer.from(s).toString("base64");
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === "@/db") return { url: stub("export const db=globalThis.__genericChannelContract.db"), shortCircuit: true };
    if (specifier === "@/lib/brief-runner") return { url: stub("export const runBrief=globalThis.__genericChannelContract.runBrief"), shortCircuit: true };
    if (specifier === "next/server") return next("next/server.js", context);
    if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../../", import.meta.url)).href, shortCircuit: true };
    return next(specifier, context);
  } });
  try {
    const { NextRequest } = await import("next/server");
    const { POST } = await import("../../app/api/channels/[token]/route.ts");
    const params = { params: Promise.resolve({ token: "not-a-real-token" }) };
    const call = (body: string | URLSearchParams) => POST(new NextRequest("http://localhost/api/channels/fixture", {
      method: "POST", body, headers: { "idempotency-key": "opaque-fixture", ...(typeof body === "string" ? { "content-type": "application/json" } : {}) },
    }), params);
    let settled = false;
    const pending = call(JSON.stringify({ text: "synthetic brief" })).then(r => { settled = true; return r; });
    await entered.promise;
    assert.equal(settled, false, "HTTP acceptance is not reported before the actual result");
    assert.deepEqual(inserts, ["messages", "events"]);
    release.resolve();
    const done = await pending;
    assert.equal(done.status, 200);
    assert.deepEqual(await done.json(), { ok: true, org: "Fixture team", lead: "Fixture lead", runId: "fixture-run", status: "COMPLETED", summary: "recorded outcome", channel: "The report is posted in Fixture team's channel." });
    assert.deepEqual(inserts, ["messages", "events", "channel_deliveries"]);
    outcome = "FAILED";
    const failed = await call(new URLSearchParams({ text: "synthetic failure" }));
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).ok, false);
    const writes = inserts.length;
    cooldown = false;
    assert.equal((await call(JSON.stringify({ text: "distinct brief" }))).status, 429);
    const keys = channelOccurrenceKeys("workspace", "channel", "not-a-real-token", "synthetic failure", "opaque-fixture");
    rows.runs = [{ id: "earlier-run", key: keys.scoped }];
    rows.channel_deliveries = [{ status: "FAILED", summary: "old failure" }];
    const repeated = await call(JSON.stringify({ text: "synthetic failure" }));
    assert.equal(repeated.status, 502);
    const prior = await repeated.json();
    assert.deepEqual([prior.deduplicated, prior.runId, prior.summary], [true, "earlier-run", "old failure"]);
    assert.equal(calls, 2); assert.equal(inserts.length, writes);
    rows.channel_deliveries = [];
    const unresolved = await call(JSON.stringify({ text: "synthetic failure" }));
    assert.equal(unresolved.status, 409);
    assert.doesNotMatch(await unresolved.text(), /earlier-run|old failure/);
    assert.equal(calls, 2); assert.equal(inserts.length, writes);
  } finally { release.resolve(); hooks.deregister(); delete obj.__genericChannelContract; }
});
