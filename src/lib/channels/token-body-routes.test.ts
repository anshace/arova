import { test, after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { PgDialect } from "drizzle-orm/pg-core";
import { getTableName, type SQLWrapper, type Table } from "drizzle-orm";

const MAX_BYTES = 1024 * 1024;
const fixture = { reads: [] as string[], writes: 0, exists: true, outboundOnly: false };
const db = {
  select() { return { from(table: Table) {
    const name = getTableName(table);
    return { where(predicate: SQLWrapper) { return { async limit() {
      fixture.reads.push(name);
      if (!fixture.exists) return [];
      if (name === "triggers") return [{ id: "fixture-trigger", enabled: true, workspaceId: "fixture-workspace", teamId: "fixture-team", lastFiredAt: new Date() }];
      if (name === "agent_inboxes") return [{ id: "fixture-inbox", enabled: true, workspaceId: "fixture-workspace", agentId: "fixture-agent", allowedSenders: ["allowed@example.invalid"] }];
      if (name === "channels") return [{ id: "fixture-channel", enabled: true, workspaceId: "fixture-workspace", teamId: fixture.outboundOnly ? null : "fixture-team" }];
      if (name === "runs") {
        const params = new PgDialect().sqlToQuery(predicate.getSQL()).params;
        return [{ id: "fixture-run", key: params[1] }];
      }
      if (name === "channel_deliveries") {
        const params = new PgDialect().sqlToQuery(predicate.getSQL()).params;
        assert.deepEqual(params, ["fixture-workspace", "fixture-channel", "fixture-run", "inbound.v2", "in"]);
        return [{ status: "COMPLETED", summary: "fixture outcome" }];
      }
      throw new Error("unexpected fixture read");
    } }; } };
  } }; },
  insert() { fixture.writes++; throw new Error("unexpected fixture write"); },
  update() { fixture.writes++; throw new Error("unexpected fixture write"); },
};
Object.assign(globalThis, { __arovaTokenBodyFixture: { fixture, db } });
const stub = (source: string) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db") return { url: stub("export const db = globalThis.__arovaTokenBodyFixture.db;"), shortCircuit: true };
    if (specifier === "@/lib/brief-runner") return { url: stub("export const runBrief = () => { globalThis.__arovaTokenBodyFixture.fixture.writes++; throw new Error('unexpected live brief'); };"), shortCircuit: true };
    if (specifier === "@/lib/channel") return { url: stub("export const resolveLead = () => { throw new Error('unexpected lead lookup'); };"), shortCircuit: true };
    if (specifier === "@/lib/work-queue") return { url: stub("export const enqueueJob = () => { globalThis.__arovaTokenBodyFixture.fixture.writes++; throw new Error('unexpected queue'); }; export const queueWorkerIsLive = async () => false;"), shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../../", import.meta.url)).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
after(() => hooks.deregister());

test("authenticated token text routes bound declared and actual request bytes before starting work", async () => {
  const { NextRequest } = await import("next/server");
  const trigger = await import("../../app/api/trigger/route.ts");
  const inbox = await import("../../app/api/inbox/[token]/route.ts");
  const channel = await import("../../app/api/channels/[token]/route.ts");
  const params = { params: Promise.resolve({ token: "synthetic-token" }) };
  const request = (path: string, body: string | ReadableStream<Uint8Array<ArrayBuffer>>, length?: string, auth = true) =>
    new NextRequest(`http://localhost${path}`, { method: "POST", body, duplex: "half", headers: {
      "content-type": "application/json",
      ...(auth ? { authorization: "Bearer synthetic-token" } : {}),
      ...(length !== undefined ? { "content-length": length } : {}),
    } });
  const routes = [
    { path: "/api/trigger", handler: trigger.POST, read: "triggers" },
    { path: "/api/inbox/synthetic-token", handler: (req: InstanceType<typeof NextRequest>) => inbox.POST(req, params), read: "agent_inboxes" },
    { path: "/api/channels/synthetic-token", handler: (req: InstanceType<typeof NextRequest>) => channel.POST(req, params), read: "channels" },
  ];
  for (const { path, handler, read } of routes) {
    fixture.exists = true;
    fixture.reads.length = 0;
    assert.equal((await handler(request(path, "{}", String(MAX_BYTES + 1)))).status, 413);
    assert.deepEqual(fixture.reads, [read]);
    fixture.reads.length = 0;
    assert.equal((await handler(request(path, "{}", "invalid"))).status, 400);
    assert.deepEqual(fixture.reads, [read]);

    fixture.reads.length = 0;
    let pulled = 0, cancelled = false;
    const chunk = new Uint8Array(64 * 1024);
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) { if (pulled >= 20) { controller.close(); return; } pulled++; controller.enqueue(chunk); },
      cancel() { cancelled = true; },
    });
    assert.equal((await handler(request(path, body))).status, 413);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(cancelled);
    assert.ok(pulled < 20);
    assert.deepEqual(fixture.reads, [read]);

    fixture.exists = false;
    fixture.reads.length = 0;
    const unknown = request(path, "{}", String(MAX_BYTES + 1));
    assert.equal((await handler(unknown)).status, 404);
    assert.equal(unknown.bodyUsed, false, "unknown token must refuse before reading the body");
    assert.deepEqual(fixture.reads, [read]);
  }

  fixture.exists = true;
  for (const form of [
    new URLSearchParams({ text: "x".repeat(MAX_BYTES) }),
    (() => { const f = new FormData(); f.set("text", "x".repeat(MAX_BYTES)); return f; })(),
  ]) {
    fixture.reads.length = 0;
    const oversizedForm = new NextRequest("http://localhost/api/channels/synthetic-token", { method: "POST", body: form });
    assert.equal((await channel.POST(oversizedForm, params)).status, 413, "the form parser has the same byte admission cap");
    assert.deepEqual(fixture.reads, ["channels"]);
  }
  fixture.reads.length = 0;
  const missing = request("/api/trigger", "{}", String(MAX_BYTES + 1), false);
  assert.equal((await trigger.POST(missing)).status, 401);
  assert.equal(missing.bodyUsed, false);
  assert.deepEqual(fixture.reads, []);

  fixture.outboundOnly = true;
  const outbound = request("/api/channels/synthetic-token", "{}", String(MAX_BYTES + 1));
  assert.equal((await channel.POST(outbound, params)).status, 400);
  assert.equal(outbound.bodyUsed, false);
  fixture.outboundOnly = false;
  assert.equal(fixture.writes, 0);
});

test("admitted JSON and form text retain existing cooldown, sender, deduplication and validation semantics", async () => {
  const { NextRequest } = await import("next/server");
  const trigger = await import("../../app/api/trigger/route.ts");
  const inbox = await import("../../app/api/inbox/[token]/route.ts");
  const channel = await import("../../app/api/channels/[token]/route.ts");
  const params = { params: Promise.resolve({ token: "synthetic-token" }) };
  fixture.exists = true; fixture.outboundOnly = false;
  const json = (path: string, value: unknown) => new NextRequest(`http://localhost${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer synthetic-token", "idempotency-key": "fixture-id" }, body: JSON.stringify(value) });

  fixture.reads.length = 0;
  assert.equal((await trigger.POST(json("/api/trigger", { text: "fixture brief" }))).status, 429);
  assert.deepEqual(fixture.reads, ["triggers"]);
  assert.equal((await trigger.POST(json("/api/trigger", { text: "x" }))).status, 400);
  const denied = await inbox.POST(json("/api/inbox/synthetic-token", { from: "other@example.invalid", text: "fixture message" }), params);
  assert.equal(denied.status, 200);
  assert.match((await denied.json()).refused, /allow-list/);
  const malformed = new NextRequest("http://localhost/api/inbox/synthetic-token", { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
  assert.deepEqual(await (await inbox.POST(malformed, params)).json(), { ok: true, ignored: true }, "the inbox keeps its malformed/empty-event acknowledgement");
  for (const length of [null, "0"]) {
    const empty = new NextRequest("http://localhost/api/inbox/synthetic-token", { method: "POST", headers: length === null ? {} : { "content-length": length } });
    const ignored = await inbox.POST(empty, params);
    assert.equal(ignored.status, 200);
    assert.deepEqual(await ignored.json(), { ok: true, ignored: true }, "a genuinely empty inbox event is still acknowledged");
  }

  const formData = new FormData();
  formData.set("text", "fixture brief");
  const urlencoded = new URLSearchParams({ text: "fixture brief" });
  const maxText = "😀".repeat(2000); // 4,000 UTF-16 units, including a larger encoded form envelope.
  const maxForm = new FormData();
  maxForm.set("text", maxText);
  const requests = [
    json("/api/channels/synthetic-token", { text: "fixture brief" }),
    new NextRequest("http://localhost/api/channels/synthetic-token", { method: "POST", body: formData, headers: { "idempotency-key": "fixture-id" } }),
    new NextRequest("http://localhost/api/channels/synthetic-token", { method: "POST", body: urlencoded, headers: { "idempotency-key": "fixture-id" } }),
    json("/api/channels/synthetic-token", { text: maxText }),
    new NextRequest("http://localhost/api/channels/synthetic-token", { method: "POST", body: maxForm, headers: { "idempotency-key": "fixture-id" } }),
    new NextRequest("http://localhost/api/channels/synthetic-token", { method: "POST", body: new URLSearchParams({ text: maxText }), headers: { "idempotency-key": "fixture-id" } }),
  ];
  for (const request of requests) {
    fixture.reads.length = 0;
    const response = await channel.POST(request, params);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.runId, "fixture-run");
    assert.equal(result.deduplicated, true);
    assert.deepEqual(fixture.reads, ["channels", "runs", "channel_deliveries"]);
  }
  fixture.reads.length = 0;
  assert.equal((await channel.POST(json("/api/channels/synthetic-token", { text: "x".repeat(4001) }), params)).status, 400);
  assert.deepEqual(fixture.reads, ["channels"]);
  assert.equal(fixture.writes, 0, "no real brief, message, queue, or database mutation");
});
