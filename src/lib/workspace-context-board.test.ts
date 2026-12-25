import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { WORKSPACE_CONTEXT_HEADER } from "./workspace-context.ts";

const A = "50000000-0000-4000-8000-000000000001";
const B = "50000000-0000-4000-8000-000000000002";
const f = { actor: null as { workspaceId: string; role: string } | null, demo: B, queries: 0, dispatches: 0, cookieReads: 0, boardActor: null as unknown, afterCallbacks: [] as (() => Promise<void>)[], ticks: [] as string[] };
Object.assign(globalThis, { __arovaContextBoardFixture: f });
const stub = (source: string) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const nextServerUrl = pathToFileURL(createRequire(import.meta.url).resolve("next/server.js")).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db") return { url: stub("export const db={select(){const f=globalThis.__arovaContextBoardFixture;f.queries++;return{from:()=>({where:()=>({limit:async()=>[{id:f.actor?.workspaceId??f.demo,name:'Fixture'}]})})}}};"), shortCircuit: true };
    if (specifier === "next/headers") return { url: stub("export const cookies=async()=>{const f=globalThis.__arovaContextBoardFixture;f.cookieReads++;return {get:()=>({value:f.demo})};};"), shortCircuit: true };
    if (specifier === "@/lib/auth-sessions") return { url: stub("export const readActor=async()=>globalThis.__arovaContextBoardFixture.actor;"), shortCircuit: true };
    if (specifier === "@/lib/audit") return { url: stub("export const audit=async()=>{throw Error('unexpected fixture audit')};"), shortCircuit: true };
    if (specifier === "@/lib/auth-providers") return { url: stub("export const signInChoices=()=>[];"), shortCircuit: true };
    if (specifier === "@/lib/routine-runner") return { url: stub("export const tickWorkspaceOnLoad=async(id)=>{globalThis.__arovaContextBoardFixture.ticks.push(id);return true};"), shortCircuit: true };
    if (specifier === "@/lib/board-payload") return { url: stub("export const board=async(id,actor)=>{globalThis.__arovaContextBoardFixture.boardActor=actor;return {workspace:{id}};};"), shortCircuit: true };
    if (specifier === "@/lib/board-core") return { url: stub('export const cookieName="arova_workspace";'), shortCircuit: true };
    if (specifier === "@/lib/board-actions") return { url: stub("export const dispatchAction=async()=>{globalThis.__arovaContextBoardFixture.dispatches++;return {result:{}};};"), shortCircuit: true };
    if (specifier === "next/server") return { url: stub(`export { NextRequest, NextResponse } from ${JSON.stringify(nextServerUrl)}; export const after=fn=>globalThis.__arovaContextBoardFixture.afterCallbacks.push(fn);`), shortCircuit: true };
    if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../", import.meta.url)).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

test("actual board writes verify workspace context; authorized reads alone register the scheduling fallback", async () => {
  const prior = process.env.REQUIRE_SIGNIN;
  try {
    const { NextRequest } = await import("next/server");
    const { GET, POST } = await import("../app/api/board/route.ts");
    const request = (displayed: string | null, body = '{"action":"fixture"}') => new NextRequest("http://localhost/api/board", { method:"POST", headers:{ "content-type":"application/json", origin:"http://localhost", ...(displayed ? {[WORKSPACE_CONTEXT_HEADER]:displayed}: {}) }, body });
    process.env.REQUIRE_SIGNIN="1";
    f.actor=null;
    assert.equal((await POST(request(A))).status,401);
    assert.equal(f.dispatches,0);
    assert.equal(f.cookieReads,0,"required sign-in never falls back to the legacy cookie");
    f.actor={workspaceId:A,role:"owner"};
    for (const context of [null,B]) {
      const req=request(context,"not json");
      const response=await POST(req);
      assert.equal(response.status,409);
      assert.equal((await response.json()).code,"WORKSPACE_CHANGED");
      assert.equal(req.bodyUsed,false);
    }
    assert.equal(f.queries,0);
    assert.equal(f.dispatches,0);
    let cancelled = false, reads = 0;
    const chunk = new Uint8Array(512 * 1024);
    const oversized = new NextRequest("http://localhost/api/board", { method: "POST", headers: { [WORKSPACE_CONTEXT_HEADER]: A }, duplex: "half", body: new ReadableStream({
      pull(c) { if (++reads > 8) c.close(); else c.enqueue(chunk); }, cancel() { cancelled = true; },
    }) });
    assert.equal((await POST(oversized)).status, 413);
    assert.equal(cancelled, true);
    assert.ok(reads < 8);
    assert.equal(f.dispatches, 0);
    const response=await POST(request(A));
    assert.equal(response.status,200);
    assert.equal((await response.json()).board.workspace.id,A);
    assert.equal(f.dispatches,1);
    assert.deepEqual(f.boardActor,f.actor);
    f.actor={workspaceId:A,role:"viewer"};
    assert.equal((await POST(request(A))).status,403);
    f.actor={workspaceId:A,role:"unknown"};
    assert.equal((await POST(request(A))).status,403);
    assert.equal(f.dispatches,1);
    process.env.REQUIRE_SIGNIN="0";
    f.actor=null;
    const optional=await POST(request(null));
    assert.equal(optional.status,200);
    assert.equal((await optional.json()).board.workspace.id,B);
    assert.equal(f.dispatches,2);
    assert.equal(f.boardActor,null);

    // The board fallback captures the same verified workspace after the response; unauthenticated
    // or invalid memberships must not register a callback that could claim automatic work.
    process.env.REQUIRE_SIGNIN="1";
    f.actor=null;
    assert.equal((await GET()).status,401);
    assert.equal(Number(f.afterCallbacks.length),0);
    f.actor={workspaceId:A,role:"unknown"};
    assert.equal((await GET()).status,403);
    assert.equal(Number(f.afterCallbacks.length),0);
    f.actor={workspaceId:A,role:"owner"};
    const boardRead=await GET();
    assert.equal(boardRead.status,200);
    assert.equal((await boardRead.json()).workspace.id,A);
    assert.equal(Number(f.afterCallbacks.length),1);
    assert.deepEqual(f.ticks,[]);
    const callback = f.afterCallbacks.at(0);
    assert.ok(callback);
    await callback();
    assert.deepEqual(f.ticks,[A]);
  } finally {
    if (prior===undefined) delete process.env.REQUIRE_SIGNIN; else process.env.REQUIRE_SIGNIN=prior;
    hooks.deregister();
  }
});
