import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Actor } from "./auth-sessions.ts";

const A = "81000000-0000-4000-8000-000000000001", B = "81000000-0000-4000-8000-000000000002";
const U = "81000000-0000-4000-8000-000000000003", V = "81000000-0000-4000-8000-000000000004";
const identity = (role: Actor["role"], workspaceId=A, userId=U): Actor => ({ userId, workspaceId, role, name:"Fixture",email:"fixture@example.invalid",picture:"" });
const at = "2026-12-25 00:00:00+00";
const channelToken = "synthetic-board-channel-credential", inboxToken = "synthetic-board-inbox-credential";
const f = { current: null as Actor | null, demo: null as string | null, reveals: false, actorReads: 0, cookieReads: 0, tokenQueries: 0 };
const db = drizzle(async (query, params) => {
  if (query.includes('from "channels"') || query.includes('from "agent_inboxes"')) {
    assert.deepEqual(params,[A]);
    f.tokenQueries++;
    if(f.reveals)assert.match(query,/"token"/);else assert.doesNotMatch(query,/"token"/);
    if (query.includes('from "channels"')) return {rows:[[A,A,null,"Fixture channel","webhook","https://fixture.invalid",f.reveals?channelToken:null,true,null,null,null,null,0,0,null,at]]};
    return {rows:[[A,A,V,f.reveals?inboxToken:null,"fixture-inbox",'["fixture@example.invalid"]',true,null,at]]};
  }
  if(query.includes('from "workspaces"') && query.includes("statement_timestamp()"))return {rows:[[A,"Fixture workspace","UTC",null,null,null,null,at,Date.parse(at)]]};
  // The rest of the real board reads an empty synthetic workspace's optional collections.
  return {rows:[]};
});
Object.assign(globalThis,{ __arovaInboundBoardFixture:{f,db} });
const stub = (source:string) => "data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const hooks=registerHooks({
  resolve(specifier,context,nextResolve){
    const modules:Record<string,string> = {
      "@/db":"export const db=globalThis.__arovaInboundBoardFixture.db;",
      "next/headers":'export const cookies=async()=>{const f=globalThis.__arovaInboundBoardFixture.f;f.cookieReads++;return {get:()=>f.demo?{value:f.demo}:undefined}};',
      "@/lib/auth-sessions":'export const readActor=async()=>{const f=globalThis.__arovaInboundBoardFixture.f;f.actorReads++;return f.current};export const listPeople=async()=>[];',
      "@/lib/auth-restore-lifecycle":"export const listAuthenticatedWorkspaces=async()=>[];",
      "@/lib/board-core":'export const cookieName="arova_workspace";export const maxDelegations=()=>6;',
      "@/lib/channels":'export const redactTarget=()=>"fixture.invalid";',
      "@/lib/model-gateway":"export const loadProfiles=()=>[];export const modelSelections=()=>[];",
      "@/lib/sandbox":'export const sandboxProvider={name:"unconfigured",capabilities:{}};',
      "@/lib/budget":"export const usageToday=async()=>[];export const dailyCallLimit=()=>0;export const num=Number;",
      "@/lib/worker-config":'export const alwaysOn=()=>"manual";export const cronState=()=>"off";export const driverState=()=>"off";export const schedulerIntervalSeconds=()=>60;export const workerEnabled=()=>false;',
      "@/lib/auth-providers":"export const loadAuthProviders=()=>({providers:[],incomplete:[]});",
      "@/lib/cost":"export const parsePricing=()=>[];export const costUsd=()=>null;",
      "@/lib/registry":"export const buildRegistry=()=>[];",
      "@/lib/tools":'export const normaliseCapabilities=x=>x;export const unavailableReason=()=>"fixture";',
    };
    if(modules[specifier])return {url:stub(modules[specifier]),shortCircuit:true};
    if(specifier.startsWith("@/"))return {url:new URL(specifier.slice(2)+".ts",new URL("../",import.meta.url)).href,shortCircuit:true};
    return nextResolve(specifier,context);
  },
});
test("actual board payload redacts both inbound tokens by bound and current actor role and demo context",async()=>{
  const previous=process.env.REQUIRE_SIGNIN;
  try{
    const {board}=await import("./board-payload.ts");
    const run=async(bound:Actor|null|undefined,current:Actor|null,required:boolean,demo:string|null,reveals:boolean)=>{
      const count=f.tokenQueries;f.current=current;f.demo=demo;f.reveals=reveals;f.actorReads=0;f.cookieReads=0;
      process.env.REQUIRE_SIGNIN=required?"1":"0";
      const value=await board(A,bound);
      assert.equal(f.tokenQueries,count+2);
      assert.equal(value.channels[0].name,"Fixture channel");assert.equal(value.inboxes[0].slug,"fixture-inbox");
      assert.equal(value.channels[0].token,reveals?channelToken:null);assert.equal(value.inboxes[0].token,reveals?inboxToken:null);
      if(!reveals){assert.ok(!JSON.stringify(value).includes(channelToken));assert.ok(!JSON.stringify(value).includes(inboxToken));}
      return { actorReads:f.actorReads,cookieReads:f.cookieReads };
    };
    assert.deepEqual(await run(identity("viewer"),identity("viewer"),true,A,false),{actorReads:0,cookieReads:0});
    for(const role of ["owner","operator","member"] as const){
      assert.deepEqual(await run(identity(role),identity(role),true,null,true),{actorReads:1,cookieReads:0});
    }
    await run(identity("owner"),identity("viewer"),true,null,false);
    await run(identity("operator"),identity("operator",B),false,A,false);
    await run(identity("owner"),identity("owner",A,V),false,A,false);
    await run(identity("owner"),null,false,A,false);
    assert.deepEqual(await run(null,null,true,A,false),{actorReads:0,cookieReads:0});
    assert.deepEqual(await run(null,null,false,A,true),{actorReads:1,cookieReads:1});
    await run(null,identity("viewer"),false,A,false);
    await run(null,null,false,B,false);
    assert.deepEqual(await run(undefined,identity("operator"),true,null,true),{actorReads:1,cookieReads:0});
    await run(undefined,identity("viewer"),true,A,false);
    await run(undefined,null,false,A,true);
  }finally{
    if(previous===undefined)delete process.env.REQUIRE_SIGNIN;else process.env.REQUIRE_SIGNIN=previous;
    hooks.deregister();
  }
});
