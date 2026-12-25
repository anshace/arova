import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { drizzle } from "drizzle-orm/pg-proxy";
import { hashSessionToken } from "./auth-admission.ts";

const current = "fixture-current-signout-token", other = "fixture-other-browser-token";
const f = { cookie: current as string | null, cookieReads: 0, cookieDeletes: 0, queries: 0, stored: new Set([hashSessionToken(current), hashSessionToken(other)]) };
const db = drizzle(async (sql, params) => {
  f.queries++;
  assert.match(sql, /^delete from "sessions" where "sessions"\."token_hash" = \$1$/);
  assert.deepEqual(params, [hashSessionToken(f.cookie!)], "delete only the stored hash for this browser");
  f.stored.delete(String(params[0]));
  return { rows: [] };
});
Object.assign(globalThis,{ __arovaSignOutFixture:{f,db} });
const stub = (source:string)=>"data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const hooks=registerHooks({
  resolve(specifier,context,nextResolve){
    if(specifier==="@/db")return{url:stub("export const db=globalThis.__arovaSignOutFixture.db;"),shortCircuit:true};
    if(specifier==="next/headers")return{url:stub(`
      export const cookies=async()=>{const f=globalThis.__arovaSignOutFixture.f;f.cookieReads++;return {
        get(name){if(name!=="arova_session")throw Error("unexpected cookie");return f.cookie?{value:f.cookie}:undefined;},
        delete(name){if(name!=="arova_session")throw Error("unexpected cookie");f.cookieDeletes++;f.cookie=null;}
      }};
    `),shortCircuit:true};
    if(specifier==="next/server")return nextResolve("next/server.js",context);
    if(specifier.startsWith("@/"))return{url:new URL(specifier.slice(2)+".ts",new URL("../",import.meta.url)).href,shortCircuit:true};
    return nextResolve(specifier,context);
  },
});
test("actual signout route refuses cross-origin before cookie/database access and ends only its own session",async()=>{
  try{
    const {NextRequest}=await import("next/server");
    const {POST}=await import("../app/api/auth/signout/route.ts");
    const request=(origin?:string)=>new NextRequest("https://fixture.invalid/api/auth/signout",{method:"POST",headers:origin===undefined?{}:{origin}});
    for(const origin of ["https://other.example.invalid","null"]){
      const r=await POST(request(origin));
      assert.equal(r.status,403);
      assert.match((await r.json()).error,/Cross-origin/);
      assert.equal(r.headers.get("cache-control"),"private, no-store");
    }
    assert.deepEqual({cookie:f.cookie,reads:f.cookieReads,deletes:f.cookieDeletes,queries:f.queries},{cookie:current,reads:0,deletes:0,queries:0});
    assert.deepEqual(f.stored,new Set([hashSessionToken(current),hashSessionToken(other)]));

    const r=await POST(request("https://fixture.invalid"));
    assert.equal(r.status,303);assert.equal(r.headers.get("location"),"https://fixture.invalid/");
    assert.equal(r.headers.get("cache-control"),"private, no-store");
    assert.deepEqual({cookie:f.cookie,reads:f.cookieReads,deletes:f.cookieDeletes,queries:f.queries},{cookie:null,reads:1,deletes:1,queries:1});
    assert.deepEqual(f.stored,new Set([hashSessionToken(other)]));

    // An already-signed-out browser is idempotent; a direct/no-Origin client can still
    // end its own cookie session, under the same policy as other Arova write endpoints.
    assert.equal((await POST(request())).status,303);
    assert.equal(f.queries,1);
    f.cookie=current;f.stored.add(hashSessionToken(current));
    const native=await POST(request());
    assert.equal(native.status,303);
    assert.equal(f.queries,2);assert.equal(f.cookieDeletes,2);
    assert.deepEqual(f.stored,new Set([hashSessionToken(other)]));
  }finally{hooks.deregister();}
});
