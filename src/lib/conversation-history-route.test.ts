import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const workspace = "21000000-0000-4000-8000-000000000001";
const subjectId = "21000000-0000-4000-8000-000000000002";
const state = { ok: true, workspaceId: workspace, modes: [] as string[], tx: 0 };
Object.assign(globalThis, { __conversationHistoryRouteFixture: state });
const moduleUrl = (s: string) => "data:text/javascript;base64," + Buffer.from(s).toString("base64");
test("history POST rejects untrusted context and oversized or malformed forms before any database read", async () => {
  const hooks = registerHooks({ resolve(spec, ctx, next) {
    if (spec === "@/lib/workspace-access") return { shortCircuit: true, url: moduleUrl("export async function authorizeWorkspace(mode){const f=globalThis.__conversationHistoryRouteFixture;f.modes.push(mode);return {...f,status:401,error:'Sign in'};}") };
    if (spec === "@/db") return { shortCircuit: true, url: moduleUrl("export const db={async transaction(fn,cfg){if(cfg.accessMode!=='read only')throw Error('write transaction');globalThis.__conversationHistoryRouteFixture.tx++;return fn({execute:async()=>({rows:[]})});}};") };
    if (spec.startsWith("@/")) return { shortCircuit: true, url: new URL("../" + spec.slice(2) + ".ts", import.meta.url).href };
    return next(spec, ctx);
  } });
  try {
    const { POST } = await import("../app/api/history/search/route.ts");
    const form = new URLSearchParams({ kind: "seat", subjectId, q: "saved" }).toString();
    function post(body = form, extra: Record<string,string> = {}) {
      return POST(new Request("http://fixture/api/history/search", { method: "POST", body, headers: {
        "x-arova-workspace": workspace, "content-type": "application/x-www-form-urlencoded", ...extra,
      } }));
    }
    assert.equal((await post(form, { origin: "https://foreign.invalid" })).status, 403);
    assert.equal((await post(form, { "content-type": "application/json" })).status, 415);
    state.ok = false;
    assert.equal((await post()).status, 401);
    state.ok = true;
    assert.equal((await post(form, { "x-arova-workspace": "" })).status, 409);
    assert.equal((await post(form, { "x-arova-workspace": subjectId })).status, 409);
    assert.equal((await post(form + "&padding=" + "x".repeat(4096))).status, 413);
    assert.equal((await post("q=no")).status, 400);
    assert.equal(state.tx, 0);
    const result = await post();
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await result.json(), { workspaceId: workspace, matches: [], scanned: 0, next: null });
    assert.equal(state.tx, 1);
    assert.ok(state.modes.length > 0 && state.modes.every(x => x === "read"));
  } finally { hooks.deregister(); }
});
