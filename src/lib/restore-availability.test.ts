import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { authenticatedRestoreAvailability } from "./restore-availability.ts";
import { checkExpectedWorkspace, expectedWorkspaceHeaders, WORKSPACE_CONTEXT_HEADER } from "./workspace-context.ts";

const A = "40000000-0000-4000-8000-000000000001";
const B = "40000000-0000-4000-8000-000000000002";
const FOREIGN = "40000000-0000-4000-8000-000000000003";
const userId = "40000000-0000-4000-8000-000000000004";
const expiry = new Date("2027-01-05T12:00:00.000Z");
const f = {
  actor: null as { role: string; workspaceId: string; userId: string } | null,
  token: "fixture-current-token", authReads: 0, cookieAccess: 0, restores: 0, persists: 0, switches: 0,
  restoredPlan: null as Record<string, unknown> | null, mode: "success",
};
Object.assign(globalThis, { __arovaRestoreAvailabilityFixture: f });
const stub = (source: string) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db") return { url: stub("export const db = {};"), shortCircuit: true };
    if (specifier === "@/lib/auth-sessions") return { url: stub('export const sessionCookie = "arova_session"; export const readActor = async () => { const f=globalThis.__arovaRestoreAvailabilityFixture; f.authReads++; return f.actor; };'), shortCircuit: true };
    // Transaction behavior is tested separately using the actual helper; this fixture runs real
    // route authorization, body parsing, preflight, response and cookie semantics.
    if (specifier === "@/lib/auth-restore-lifecycle") return { url: stub(`
      const f=globalThis.__arovaRestoreAvailabilityFixture;
      export const createRestoredWorkspace=async(db,source,token,draft,persist)=>{
        f.restores++;
        if(!token || f.mode==="denied")return {ok:false,status:403,error:"Session changed."};
        if(f.mode==="broken")throw new Error("raw fixture driver exception");
        await persist({}, "${B}");
        return {ok:true,workspaceId:"${B}",sourceWorkspaceId:source.workspaceId};
      };
      export const switchAuthenticatedWorkspace=async(db,source,token,target)=>{
        f.switches++;
        if(!token || (target!=="${B}"&&target!=="${A}"))return {ok:false,status:403,error:"An active authorized session is required."};
        if(target===source.workspaceId)return{ok:true,workspaceId:target,unchanged:true};
        return {ok:true,workspaceId:target,unchanged:false,token:"fixture-rotated-token",expiresAt:new Date("${expiry.toISOString()}")};
      };`), shortCircuit: true };
    if (specifier === "@/lib/restore-persist") return { url: stub("export const persistRestorePlan=async(tx,id,plan)=>{const f=globalThis.__arovaRestoreAvailabilityFixture;f.persists++;f.restoredPlan=plan;};"), shortCircuit: true };
    if (specifier === "next/headers") return { url: stub('export const cookies = async () => {const f=globalThis.__arovaRestoreAvailabilityFixture;f.cookieAccess++;return {get:(name)=>name==="arova_session"&&f.token?{value:f.token}:undefined};};'), shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../", import.meta.url)).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const emptyExport = JSON.stringify({ kind: "arova-export", version: 1, mode: "full", workspace: { name: "Fictional", timezone: "UTC" }, teams: [], agents: [], messages: [], routines: [], runs: [], steps: [], memories: [], goals: [], watches: [], skills: [], skillVersions: [] });

test("context check cannot authorize a request and required mode rejects missing/stale display ids", () => {
  assert.deepEqual(expectedWorkspaceHeaders(A), { [WORKSPACE_CONTEXT_HEADER]: A });
  assert.deepEqual(expectedWorkspaceHeaders(null), {});
  assert.equal(checkExpectedWorkspace(A, A, true).ok, true);
  assert.equal(checkExpectedWorkspace(A, B, true).ok, false);
  assert.equal(checkExpectedWorkspace(null, A, true).ok, false);
  assert.equal(checkExpectedWorkspace(null, A, false).ok, true);
  assert.equal(checkExpectedWorkspace(B, A, false).ok, false);
  assert.equal(authenticatedRestoreAvailability(false, "owner").available, false);
  assert.equal(authenticatedRestoreAvailability(true, "viewer").available, false);
  assert.equal(authenticatedRestoreAvailability(true, "owner").available, true);
});

test("actual import/switch routes reject demo, unauthorized and stale selection before data, and only switch explicitly", async () => {
  const prevEnv = process.env.REQUIRE_SIGNIN;
  try {
    const { NextRequest } = await import("next/server");
    const imports = await import("../app/api/import/route.ts");
    const selection = await import("../app/api/auth/workspace/route.ts");
    const request = (body: string, expected: string | null = A, origin = "http://localhost", path = "/api/import") => new NextRequest("http://localhost"+path, {
      method: "POST", headers: { "content-type": "application/json", origin, ...(expected ? { [WORKSPACE_CONTEXT_HEADER]: expected } : {}) }, body,
    });
    f.actor = { userId, workspaceId: A, role: "owner" };
    process.env.REQUIRE_SIGNIN = "0";
    let req = request("not JSON");
    assert.equal((await imports.POST(req)).status, 409);
    assert.equal(req.bodyUsed, false);
    assert.equal((await selection.POST(request(JSON.stringify({workspaceId:B}), A, "http://localhost", "/api/auth/workspace"))).status, 409);
    process.env.REQUIRE_SIGNIN = "1";
    for (const actor of [null,{userId,workspaceId:A,role:"viewer"},{userId,workspaceId:A,role:"operator"}]) {
      f.actor=actor; req=request("not JSON");
      assert.equal((await imports.POST(req)).status,403);
      assert.equal(req.bodyUsed,false);
    }
    f.actor={userId,workspaceId:A,role:"owner"};
    for (const header of [null,B]) {
      req=request("not JSON", header);
      const res=await imports.POST(req);
      assert.equal(res.status,409); assert.equal((await res.json()).code,"WORKSPACE_CHANGED"); assert.equal(req.bodyUsed,false);
    }
    const before = f.authReads;
    assert.equal((await imports.POST(request("not JSON", A, "https://other.example.invalid"))).status,403);
    assert.equal(f.authReads,before);
    assert.equal(f.restores,0); assert.equal(f.cookieAccess,0);
    assert.equal((await imports.POST(request("not JSON"))).status,400);
    assert.equal((await imports.POST(request('{"kind":"arova-export","mode":"audit","version":1}'))).status,400);
    assert.equal(f.restores,0);
    f.mode="denied";
    assert.equal((await imports.POST(request(emptyExport))).status,403);
    assert.equal(f.persists,0);
    f.mode="success";
    const result=await imports.POST(request(emptyExport));
    assert.equal(result.status,201);
    assert.equal(result.headers.has("set-cookie"),false,"restore must not switch selection");
    assert.equal(f.persists,1);
    const data=await result.json();
    assert.equal(data.workspaceId,B); assert.equal(data.sourceWorkspaceId,A);
    assert.match(data.note,/paused workspace/); assert.equal(f.restoredPlan?.name,"Fictional (restored)");
    const switchBody= (target:string)=>JSON.stringify({workspaceId:target});
    const switchReq=(target:string,expected:string|null=A,origin="http://localhost")=>request(switchBody(target),expected,origin,"/api/auth/workspace");
    assert.equal((await selection.POST(switchReq(B,B))).status,409);
    assert.equal((await selection.POST(switchReq(B,null))).status,409);
    assert.equal((await selection.POST(switchReq(B,A,"https://other.example.invalid"))).status,403);
    assert.equal(f.switches,0);
    assert.equal((await selection.POST(switchReq(FOREIGN))).status,403);
    const unchanged=await selection.POST(switchReq(A));
    assert.equal(unchanged.status,200); assert.equal(unchanged.headers.has("set-cookie"),false);
    const switched=await selection.POST(switchReq(B));
    assert.equal(switched.status,200);
    assert.deepEqual(await switched.json(),{ok:true,workspaceId:B});
    const cookie=switched.headers.get("set-cookie")!;
    assert.match(cookie,/arova_session=fixture-rotated-token/);
    assert.match(cookie,/HttpOnly/i); assert.match(cookie,/SameSite=lax/i); assert.match(cookie,/expires=Tue, 05 Jan 2027 12:00:00 GMT/i);
    assert.doesNotMatch(cookie,/Max-Age/i); assert.doesNotMatch(cookie,/arova_workspace/);
    f.actor=null;
    assert.equal((await selection.POST(switchReq(B))).status,401);
  } finally {
    if (prevEnv === undefined) delete process.env.REQUIRE_SIGNIN; else process.env.REQUIRE_SIGNIN=prevEnv;
    hooks.deregister();
  }
});
