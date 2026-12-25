import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { WORKSPACE_CONTEXT_HEADER } from "./workspace-context.ts";
const A="61000000-0000-4000-8000-000000000001", B="61000000-0000-4000-8000-000000000002", anchor="61000000-0000-4000-8000-000000000003";
const fixture={ ok:true, workspaceId:A, status:401, error:"Sign in", query:null as SQL|null, limit:0, modes:[] as string[] };
Object.assign(globalThis,{__historyReadFixture:fixture});
const stub=(code:string)=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const hooks=registerHooks({resolve(spec,context,next){
  if(spec==="@/lib/workspace-access") return {url:stub("export async function authorizeWorkspace(mode){const f=globalThis.__historyReadFixture;f.modes.push(mode);return f;}"),shortCircuit:true};
  if(spec==="@/db") return {url:stub("export const db={select:()=>({from:()=>({where:q=>{const f=globalThis.__historyReadFixture;f.query=q;return {orderBy:()=>({limit:async n=>{f.limit=n;return []}})}}})})};"),shortCircuit:true};
  if(spec.startsWith("@/"))return {url:new URL(spec.slice(2)+".ts",new URL("../",import.meta.url)).href,shortCircuit:true};
  return next(spec,context);
}});
test("read-only history requires current context and scopes the precise cursor as well as returned rows",async()=>{
  try{
    const {GET}=await import("../app/api/history/earlier/route.ts");
    const req=(id:string,context?:string)=>new Request("http://fixture/api/history/earlier?beforeId="+id,{headers:context?{[WORKSPACE_CONTEXT_HEADER]:context}:{}});
    fixture.ok=false;assert.equal((await GET(req(anchor,A))).status,401);
    fixture.ok=true;assert.equal((await GET(req(anchor))).status,409);
    assert.equal((await GET(req(anchor,B))).status,409);assert.equal((await GET(req("broken",A))).status,400);
    assert.equal(fixture.query,null);
    const response=await GET(req(anchor,A));assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"private, no-store");
    assert.deepEqual(await response.json(),{workspaceId:A,earlier:[],earlierHasMore:false});
    assert.deepEqual(fixture.modes,Array(5).fill("read"));assert.equal(fixture.limit,101);
    const query=new PgDialect().sqlToQuery(fixture.query!);assert.deepEqual(query.params,[A,A,anchor]);
    assert.match(query.sql,/anchor\.created_at, anchor\.id/);assert.match(query.sql,/anchor\.workspace_id = \$2 and anchor\.id = \$3/);
  }finally{hooks.deregister();}
});
