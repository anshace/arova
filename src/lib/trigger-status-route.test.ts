import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { drizzle } from "drizzle-orm/pg-proxy";
import { hashToken } from "./policy.ts";

const A = "83000000-0000-4000-8000-000000000001", B = "83000000-0000-4000-8000-000000000002";
const teamA = "83000000-0000-4000-8000-000000000003", teamOther = "83000000-0000-4000-8000-000000000004", foreignTeam = "83000000-0000-4000-8000-000000000005";
const tA = "83000000-0000-4000-8000-000000000006", tOther = "83000000-0000-4000-8000-000000000007", tForeign = "83000000-0000-4000-8000-000000000008";
const jobA = "83000000-0000-4000-8000-000000000009", jobOther = "83000000-0000-4000-8000-000000000010", jobForeign = "83000000-0000-4000-8000-000000000011";
const runA = "83000000-0000-4000-8000-000000000012", runOther = "83000000-0000-4000-8000-000000000013", foreignRun = "83000000-0000-4000-8000-000000000014";
// Synthetic fixtures only; no production trigger or token.
const tokenA = "fixture-trigger-one-bearer-token", tokenOther = "fixture-trigger-two-bearer-token", tokenForeign = "fixture-trigger-foreign-bearer-token";
const at = "2026-12-25 00:00:00+00";
const f = {
  queries: [] as string[], workerReads:0,
  triggers:[
    {id:tA,workspaceId:A,teamId:teamA,hash:hashToken(tokenA),label:"Fixture one"},
    {id:tOther,workspaceId:A,teamId:teamOther,hash:hashToken(tokenOther),label:"Fixture two"},
    {id:tForeign,workspaceId:B,teamId:foreignTeam,hash:hashToken(tokenForeign),label:"Fixture foreign"},
  ],
  teams:[
    {id:teamA,workspaceId:A,name:"Organisation one"},
    {id:teamOther,workspaceId:A,name:"Organisation two"},
    {id:foreignTeam,workspaceId:B,name:"Foreign organisation"},
  ],
  jobs:[
    {id:jobA,workspaceId:A,subjectId:tA,status:"RUNNING",runId:runA},
    {id:jobOther,workspaceId:A,subjectId:tOther,status:"SUCCEEDED",runId:runOther},
    {id:jobForeign,workspaceId:B,subjectId:tForeign,status:"SUCCEEDED",runId:foreignRun},
  ],
  runs:[
    {id:runA,workspaceId:A,status:"RUNNING",summary:"One fixture report"},
    {id:runOther,workspaceId:A,status:"COMPLETED",summary:"Other fixture report"},
    {id:foreignRun,workspaceId:B,status:"COMPLETED",summary:"Foreign fixture report"},
  ],
};
const db = drizzle(async (sql,params)=>{
  f.queries.push(sql);
  assert.match(sql,/^select /,"GET status must never write or enqueue");
  if(sql.includes('from "triggers"')){
    assert.match(sql,/"triggers"\."token" = \$1/);
    const row=f.triggers.find(t=>t.hash===params[0]);
    return {rows:row?[[row.id,row.workspaceId,row.teamId,row.hash,"fixture-preview",row.label,true,at,1,at]]:[]};
  }
  if(sql.includes('from "teams"')){
    assert.match(sql,/"teams"\."id" = \$1/);assert.match(sql,/"teams"\."workspace_id" = \$2/);
    const row=f.teams.find(t=>t.id===params[0]&&t.workspaceId===params[1]);return {rows:row?[[row.name]]:[]};
  }
  if(sql.includes('from "jobs"')){
    assert.match(sql,/"jobs"\."workspace_id" = \$1/);assert.match(sql,/"jobs"\."kind" = \$2/);assert.match(sql,/"jobs"\."subject_id" = \$3/);assert.equal(params[1],"trigger_brief");
    const row=f.jobs.find(j=>j.workspaceId===params[0]&&j.subjectId===params[2]);return {rows:row?[[row.id,row.status,row.runId,null,at]]:[]};
  }
  if(sql.includes('from "runs"')){
    assert.match(sql,/"runs"\."id" = \$1/);assert.match(sql,/"runs"\."workspace_id" = \$2/);
    const row=f.runs.find(r=>r.id===params[0]&&r.workspaceId===params[1]);return {rows:row?[[row.id,row.status,row.summary]]:[]};
  }
  // Even though another trigger in the same workspace fired, status must never read a
  // workspace-wide event as a substitute for this credential's own event.
  if(sql.includes('from "events"'))assert.fail("unscoped workspace event lookup is forbidden in trigger status");
  throw Error("Unexpected fixture status query");
});
Object.assign(globalThis,{__arovaTriggerStatusFixture:{f,db}});
const stub=(source:string)=>"data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const hooks=registerHooks({
  resolve(specifier,context,nextResolve){
    if(specifier==="@/db")return{url:stub("export const db=globalThis.__arovaTriggerStatusFixture.db;"),shortCircuit:true};
    if(specifier==="@/lib/work-queue")return{url:stub("export const queueWorkerIsLive=async()=>{globalThis.__arovaTriggerStatusFixture.f.workerReads++;return true};export const enqueueJob=async()=>{throw Error('GET must not enqueue')};"),shortCircuit:true};
    if(specifier==="@/lib/channel")return{url:stub("export const resolveLead=()=>{throw Error('GET must not run')};"),shortCircuit:true};
    if(specifier==="next/server")return nextResolve("next/server.js",context);
    if(specifier.startsWith("@/"))return{url:new URL(specifier.slice(2)+".ts",new URL("../",import.meta.url)).href,shortCircuit:true};
    return nextResolve(specifier,context);
  },
});
test("actual trigger GET keeps its own job/run/status and never reads another trigger's event or foreign references", async()=>{
  try{
    const {NextRequest}=await import("next/server");
    const {GET}=await import("../app/api/trigger/route.ts");
    const request=(token?:string)=>new NextRequest("https://fixture.invalid/api/trigger",{headers:token?{authorization:"Bearer "+token}:{}});
    const missing=await GET(request());assert.equal(missing.status,404);assert.equal(f.queries.length,0);
    const unknown=await GET(request("fixture-unknown-token"));assert.equal(unknown.status,404);assert.equal(f.queries.length,1);assert.equal(f.workerReads,0);
    const first=await GET(request(tokenA));assert.equal(first.status,200);
    assert.equal(first.headers.get("cache-control"),"private, no-store");
    const a=await first.json();
    assert.equal(a.org,"Organisation one");assert.equal(a.label,"Fixture one");assert.equal(a.hits,1);assert.equal(a.lastEvent,null);
    assert.equal(a.job.id,jobA);assert.equal(a.job.runId,runA);assert.equal(a.run.summary,"One fixture report");assert.equal(a.workerLive,true);
    assert.doesNotMatch(JSON.stringify(a),/Other fixture report|Foreign fixture report|Organisation two|Foreign organisation/);
    const b=await(await GET(request(tokenOther))).json();
    assert.equal(b.org,"Organisation two");assert.equal(b.job.id,jobOther);assert.equal(b.run.summary,"Other fixture report");assert.equal(b.lastEvent,null);
    assert.doesNotMatch(JSON.stringify(b),/One fixture report|Foreign fixture report/);
    const foreign=await(await GET(request(tokenForeign))).json();
    assert.equal(foreign.org,"Foreign organisation");assert.equal(foreign.job.id,jobForeign);assert.equal(foreign.run.summary,"Foreign fixture report");
    // Even a malformed stored cross-workspace pointer must not grant access to the other row
    // (or expose its dangling/foreign run id through the public job).
    f.triggers[0].teamId=foreignTeam;f.jobs[0].runId=foreignRun;
    const corrupted=await(await GET(request(tokenA))).json();
    assert.equal(corrupted.org,null);assert.equal(corrupted.job.id,jobA);assert.equal(corrupted.job.runId,null);assert.equal(corrupted.run,null);assert.equal(corrupted.lastEvent,null);
    assert.ok(!JSON.stringify(corrupted).includes(foreignRun));assert.doesNotMatch(JSON.stringify(corrupted),/Foreign organisation|Foreign fixture report/);
    assert.ok(f.queries.every(q=>!q.includes('from "events"')));
    assert.equal(f.workerReads,4);
  }finally{hooks.deregister()}
});
