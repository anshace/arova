import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/pg-proxy";
import { WORKSPACE_CONTEXT_HEADER } from "./workspace-context.ts";

// Execute the real route handlers and Drizzle's SQL generator with isolated, synthetic fixtures.
// The proxy driver below simulates rows, not a live PostgreSQL server or real user sessions.
const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const MISSING = "00000000-0000-4000-8000-000000000003";
const fixture = {
  actor: null as { workspaceId: string; role: string } | null,
  cookie: undefined as string | undefined,
  cookieReads: 0,
  expectedWorkspace: A,
  queries: [] as string[],
  subscriptions: new Map<string, { workspaceId: string; keys: string }>(),
};
const paramFor = (sql: string, params: unknown[], column: "workspace_id" | "endpoint") => {
  const match = sql.match(new RegExp(`"push_subscriptions"\\."${column}"\\s*=\\s*\\$(\\d+)`));
  assert.ok(match, `missing ${column} predicate in ${sql}`);
  return String(params[Number(match[1]) - 1]);
};
const db = drizzle(async (sql, params) => {
  fixture.queries.push(sql);
  if (sql.startsWith("select") && sql.includes('from "workspaces"')) {
    const id = String(params[0]);
    if (id !== A && id !== B) return { rows: [] };
    return { rows: [[id, "Fixture workspace", "UTC", null, null, null, null, "2026-01-01 00:00:00+00"]] };
  }
  if (sql.startsWith("select")) {
    assert.equal(params[0], fixture.expectedWorkspace, "all export reads must use the session's workspace");
    return { rows: [] };
  }
  if (sql.startsWith('insert into "push_subscriptions"')) {
    const workspaceId = String(params[0]);
    const endpoint = String(params[1]);
    assert.equal(workspaceId, fixture.expectedWorkspace);
    const update = sql.split(" do update set ")[1];
    assert.ok(update, "registration must use an atomic conflict update");
    const [assignments, predicate] = update.split(" where ");
    assert.ok(!assignments.includes('"workspace_id"'), "upsert must never transfer ownership");
    assert.ok(predicate, "conflicting endpoint updates must be workspace-scoped");
    const owner = paramFor(predicate, params, "workspace_id");
    assert.equal(owner, workspaceId);
    const existing = fixture.subscriptions.get(endpoint);
    if (existing && existing.workspaceId !== owner) return { rows: [] };
    fixture.subscriptions.set(endpoint, { workspaceId, keys: String(params[2]) });
    return { rows: [["00000000-0000-4000-8000-000000000010"]] };
  }
  if (sql.startsWith('delete from "push_subscriptions"')) {
    const workspaceId = paramFor(sql, params, "workspace_id");
    const endpoint = paramFor(sql, params, "endpoint");
    assert.equal(workspaceId, fixture.expectedWorkspace);
    if (fixture.subscriptions.get(endpoint)?.workspaceId === workspaceId) fixture.subscriptions.delete(endpoint);
    return { rows: [] };
  }
  throw new Error(`Unexpected fixture query: ${sql}`);
});
Object.assign(globalThis, { __arovaAccessRouteFixture: { fixture, db } });
const stub = (source: string) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db") return { url: stub("export const db = globalThis.__arovaAccessRouteFixture.db;"), shortCircuit: true };
    if (specifier === "next/headers") return { url: stub("export const cookies = async () => { const f=globalThis.__arovaAccessRouteFixture.fixture; f.cookieReads++; return {get:()=>f.cookie?{value:f.cookie}:undefined}; };"), shortCircuit: true };
    if (specifier === "./auth-sessions.ts" && context.parentURL?.endsWith("/workspace-access.ts")) return { url: stub("export const readActor = async () => globalThis.__arovaAccessRouteFixture.fixture.actor;"), shortCircuit: true };
    if (specifier === "./board-core.ts" && context.parentURL?.endsWith("/workspace-access.ts")) return { url: stub('export const cookieName = "arova_workspace";'), shortCircuit: true };
    if (specifier === "@/lib/channels") return { url: stub("export const redactTarget = () => 'fixture';"), shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../", import.meta.url)).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

test("workspace routes share auth, role, CSRF and ownership boundaries", async () => {
  const { NextRequest } = await import("next/server");
  const exports = await import("../app/api/export/route.ts");
  const uploads = await import("../app/api/upload/route.ts");
  const transcription = await import("../app/api/transcribe/route.ts");
  const push = await import("../app/api/push/subscribe/route.ts");
  const originalDir = process.cwd();
  const scratch = await mkdtemp(join(tmpdir(), "arova-access-route-test-"));
  const envKeys = ["REQUIRE_SIGNIN", "TRANSCRIBE_BASE_URL", "TRANSCRIBE_API_KEY", "TRANSCRIBE_MODEL"];
  const priorEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  const priorFetch = globalThis.fetch;
  const endpoint = "https://push.example.invalid/subscription-fixture";
  const pushBody = (keys = "fixture-public-key") => JSON.stringify({ endpoint, keys: { p256dh: keys, auth: "fixture-auth" } });
  const post = (path: string, body?: BodyInit, displayed: string | null = fixture.expectedWorkspace) => new NextRequest(`http://localhost${path}`, { method: "POST", body, headers: { ...(typeof body === "string" ? { "content-type": "application/json" } : {}), ...(displayed ? { [WORKSPACE_CONTEXT_HEADER]: displayed } : {}) } });
  const del = (origin = "http://localhost", displayed: string | null = fixture.expectedWorkspace) => new NextRequest("http://localhost/api/push/subscribe", { method: "DELETE", body: JSON.stringify({ endpoint }), headers: { "content-type": "application/json", origin, ...(displayed ? { [WORKSPACE_CONTEXT_HEADER]: displayed } : {}) } });
  const getFile = (id = A) => new NextRequest(`http://localhost/api/upload?id=${id}&name=fixture.txt`);
  const getExport = () => new NextRequest("http://localhost/api/export?mode=full");
  let outboundCalls = 0;
  globalThis.fetch = async input => {
    outboundCalls++;
    assert.equal(String(input), "https://transcribe.example.invalid/audio/transcriptions");
    return new Response(JSON.stringify({ text: "fixture transcript" }), { status: 200 });
  };

  try {
    process.chdir(scratch);
    process.env.REQUIRE_SIGNIN = "1";
    process.env.TRANSCRIBE_BASE_URL = "https://transcribe.example.invalid";
    process.env.TRANSCRIBE_API_KEY = "fixture-key-not-a-secret";
    process.env.TRANSCRIBE_MODEL = "fixture-model";
    fixture.actor = null;
    for (const cookie of [undefined, A]) {
      fixture.cookie = cookie;
      const results = await Promise.all([
        exports.GET(getExport()), uploads.GET(getFile()), uploads.POST(post("/api/upload")),
        transcription.POST(post("/api/transcribe")), push.POST(post("/api/push/subscribe", pushBody())), push.DELETE(del()),
      ]);
      for (const result of results) assert.equal(result.status, 401);
    }
    assert.equal(fixture.queries.length, 0, "missing/revoked sessions refuse before storage is consulted");
    assert.equal(fixture.cookieReads, 0, "required sign-in must never consult the demo cookie");
    assert.equal(outboundCalls, 0, "unauthorized requests must not call the transcription provider");

    fixture.cookie = B;
    fixture.actor = { workspaceId: A, role: "operator" };
    fixture.expectedWorkspace = A;
    for (const method of ["POST", "DELETE"] as const) {
      const tooLarge = new NextRequest("http://localhost/api/push/subscribe", { method, body: " ".repeat(16 * 1024 + 1), headers: { origin: "http://localhost", [WORKSPACE_CONTEXT_HEADER]: A } });
      assert.equal((await push[method](tooLarge)).status, 413);
    }
    assert.equal(fixture.subscriptions.size, 0);
    const exp = await exports.GET(getExport());
    assert.equal(exp.status, 200);
    assert.equal((await exp.json()).workspace.id, A);
    assert.match(exp.headers.get("cache-control") ?? "", /no-store/);
    const form = new FormData();
    form.append("files", new File(["fictional attachment"], "fixture.txt", { type: "text/plain" }));
    const upload = await uploads.POST(post("/api/upload", form));
    assert.equal(upload.status, 200);
    const { id } = (await upload.json()).attachments[0];
    const audio = new FormData();
    audio.append("audio", new File(["fixture audio"], "fixture.webm", { type: "audio/webm" }));
    const transcribed = await transcription.POST(post("/api/transcribe", audio));
    assert.equal(transcribed.status, 200);
    assert.equal((await transcribed.json()).text, "fixture transcript");
    assert.equal(outboundCalls, 1);

    fixture.actor = { workspaceId: A, role: "viewer" };
    assert.equal((await exports.GET(getExport())).status, 200);
    const downloaded = await uploads.GET(getFile(id));
    assert.equal(downloaded.status, 200);
    assert.equal(await downloaded.text(), "fictional attachment");
    assert.match(downloaded.headers.get("cache-control") ?? "", /no-store/);
    assert.equal((await uploads.POST(post("/api/upload"))).status, 403);
    assert.equal((await transcription.POST(post("/api/transcribe"))).status, 403);
    assert.equal((await push.POST(post("/api/push/subscribe", pushBody()))).status, 403);
    assert.equal((await push.DELETE(del())).status, 403);
    assert.equal(outboundCalls, 1);

    fixture.actor = { workspaceId: B, role: "operator" };
    fixture.expectedWorkspace = B;
    // Old tabs cannot accidentally write to a different newly selected signed-in workspace.
    for (const displayed of [A, null]) {
      assert.equal((await uploads.POST(post("/api/upload", undefined, displayed))).status, 409);
      assert.equal((await transcription.POST(post("/api/transcribe", undefined, displayed))).status, 409);
      assert.equal((await push.POST(post("/api/push/subscribe", pushBody(), displayed))).status, 409);
      assert.equal((await push.DELETE(del("http://localhost", displayed))).status, 409);
    }
    assert.equal(outboundCalls, 1, "stale workspace cannot call the provider or register a subscription");
    assert.equal(fixture.subscriptions.size, 0);

    assert.equal((await uploads.GET(getFile(id))).status, 404, "another workspace cannot download the fixture attachment");
    assert.equal((await exports.GET(new NextRequest(`http://localhost/api/export?mode=full&workspace=${A}`))).status, 409, "a stale download link cannot export the newly selected workspace");
    const crossOrigin = new NextRequest("http://localhost/api/push/subscribe", { method: "POST", body: pushBody(), headers: { origin: "https://other.example.invalid", "content-type": "application/json" } });
    const queryCount = fixture.queries.length;
    assert.equal((await push.POST(crossOrigin)).status, 403);
    assert.equal((await push.DELETE(del("https://other.example.invalid"))).status, 403);
    assert.equal(fixture.queries.length, queryCount, "cross-origin push changes refuse before the database");

    process.env.REQUIRE_SIGNIN = "0";
    fixture.actor = null;
    fixture.cookie = MISSING;
    assert.equal((await exports.GET(getExport())).status, 401, "a deleted workspace cookie cannot authorize");
    fixture.cookie = A;
    fixture.expectedWorkspace = A;
    assert.equal((await exports.GET(getExport())).status, 200, "the optional demo can still read its workspace");
    assert.equal((await push.POST(post("/api/push/subscribe", pushBody(), null))).status, 200);
    assert.equal(fixture.subscriptions.get(endpoint)?.workspaceId, A);
    fixture.cookie = B;
    fixture.expectedWorkspace = B;
    assert.equal((await push.POST(post("/api/push/subscribe", pushBody("other-fixture-key")))).status, 409);
    assert.equal((await push.DELETE(del())).status, 200);
    assert.equal(fixture.subscriptions.get(endpoint)?.workspaceId, A, "cross-workspace unsubscribe leaves the owner untouched");
    assert.equal(fixture.subscriptions.get(endpoint)?.keys, "fixture-public-key");
    fixture.cookie = A;
    fixture.expectedWorkspace = A;
    assert.equal((await push.POST(post("/api/push/subscribe", pushBody("updated-fixture-key")))).status, 200);
    assert.equal(fixture.subscriptions.get(endpoint)?.keys, "updated-fixture-key");
    assert.equal((await push.DELETE(del())).status, 200);
    assert.equal(fixture.subscriptions.has(endpoint), false);
    fixture.cookie = B;
    fixture.expectedWorkspace = B;
    assert.equal((await push.POST(post("/api/push/subscribe", pushBody()))).status, 200, "registration succeeds after its prior owner unsubscribes");
    assert.equal(fixture.subscriptions.get(endpoint)?.workspaceId, B);
  } finally {
    process.chdir(originalDir);
    await rm(scratch, { recursive: true, force: true });
    globalThis.fetch = priorFetch;
    for (const key of envKeys) {
      if (priorEnv[key] === undefined) delete process.env[key];
      else process.env[key] = priorEnv[key];
    }
    hooks.deregister();
  }
});
