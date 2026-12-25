import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { drizzle } from "drizzle-orm/pg-proxy";

const A="87000000-0000-4000-8000-000000000001",B="87000000-0000-4000-8000-000000000002";
const inboxA="87000000-0000-4000-8000-000000000003",inboxA2="87000000-0000-4000-8000-000000000004";
const agentA="87000000-0000-4000-8000-000000000005",agentA2="87000000-0000-4000-8000-000000000006",agentB="87000000-0000-4000-8000-000000000007";
const at="2026-12-25 00:00:00+00",sender="fixture-sender@example.invalid";
type Inbox={id:string;workspaceId:string;agentId:string;token:string;slug:string;allowedSenders:unknown;enabled:boolean;lastInboundAt:string|null};
const a:Inbox={id:inboxA,workspaceId:A,agentId:agentA,token:"synthetic-inbox-secret-a",slug:"fixture-a",allowedSenders:[sender],enabled:true,lastInboundAt:null};
const a2:Inbox={id:inboxA2,workspaceId:A,agentId:agentA2,token:"synthetic-inbox-secret-a2",slug:"fixture-a2",allowedSenders:[sender],enabled:true,lastInboundAt:null};
const f={
  inboxes:[a,a2],
  agents:[{id:agentA,workspaceId:A,status:"ACTIVE",deletedAt:null},{id:agentA2,workspaceId:A,status:"ACTIVE",deletedAt:null},{id:agentB,workspaceId:B,status:"ACTIVE",deletedAt:null}],
  jobs:[] as Record<string,unknown>[],messages:[] as Record<string,unknown>[],
  reads:0,agentReads:0,transactions:0,timestampUpdates:0,failLookup:false,failStamp:false,
};
const query=async(scope:"root"|"transaction",sql:string,params:unknown[])=>{
  if(sql.includes('from "agent_inboxes"')){
    assert.equal(scope,"root");f.reads++;assert.match(sql,/"agent_inboxes"\."token" = \$1/);
    if(f.failLookup)throw Error("synthetic token-bearing lookup failure");
    const i=f.inboxes.find(x=>x.token===params[0]);return {rows:i?[[i.id,i.workspaceId,i.agentId,i.token,i.slug,JSON.stringify(i.allowedSenders),i.enabled,i.lastInboundAt,at]]:[]};
  }
  if(sql.includes('from "agents"')){
    assert.equal(scope,"root");f.agentReads++;
    assert.match(sql,/"agents"\."id" = \$1/);assert.match(sql,/"agents"\."workspace_id" = \$2/);
    const ag=f.agents.find(x=>x.id===params[0]&&x.workspaceId===params[1]);
    return {rows:ag?[[ag.id,ag.workspaceId,null,null,"Fixture seat","Fixture role","","sparkles","violet",ag.status,"auto",null,at,ag.deletedAt]]:[]};
  }
  if(sql.startsWith('insert into "jobs"')){
    assert.equal(scope,"transaction");assert.match(sql,/on conflict \("workspace_id","idempotency_key"\) do nothing/);
    const [workspaceId,kind,subjectId,payload,idempotencyKey,createdBy]=params;
    if(f.jobs.some(j=>j.workspaceId===workspaceId&&j.idempotencyKey===idempotencyKey))return {rows:[]};
    const id="synthetic-job-"+f.jobs.length;f.jobs.push({id,workspaceId,kind,subjectId,payload:JSON.parse(String(payload)),idempotencyKey,createdBy});
    return {rows:[[id]]};
  }
  if(sql.includes('from "jobs"')){
    assert.equal(scope,"transaction");
    const existing=f.jobs.find(j=>j.workspaceId===params[0]&&j.idempotencyKey===params[1]);return {rows:existing?[[existing.id]]:[]};
  }
  if(sql.startsWith('insert into "messages"')){
    assert.equal(scope,"transaction");
    const [id,workspaceId,agentId,role,content,kind,metadata]=params;
    f.messages.push({id,workspaceId,agentId,role,content,kind,metadata:JSON.parse(String(metadata))});return {rows:[]};
  }
  if(sql.startsWith('update "agent_inboxes"')){
    assert.equal(scope,"transaction");
    assert.match(sql,/"agent_inboxes"\."id" = \$2/);assert.match(sql,/"agent_inboxes"\."workspace_id" = \$3/);assert.match(sql,/"agent_inboxes"\."enabled" = \$4/);assert.match(sql,/"agent_inboxes"\."token" = \$5/);
    if(f.failStamp)return {rows:[]}; // the inbox was no longer current at the timestamp write
    const i=f.inboxes.find(x=>x.id===params[1]&&x.workspaceId===params[2]&&x.enabled===params[3]&&x.token===params[4]);
    if(!i)return {rows:[]};i.lastInboundAt=String(params[0]);f.timestampUpdates++;return {rows:[[i.id]]};
  }
  throw Error("Unexpected synthetic inbox query");
};
const db=drizzle((sql,params)=>query("root",sql,params)),tx=drizzle((sql,params)=>query("transaction",sql,params));
const fixtureDb={select:db.select.bind(db),insert:db.insert.bind(db),update:db.update.bind(db),
  transaction:async(run:(executor:typeof tx)=>Promise<unknown>)=>{
    f.transactions++;
    const jobs=[...f.jobs],messages=[...f.messages],timestamps=f.inboxes.map(i=>i.lastInboundAt),writes=f.timestampUpdates;
    try{return await run(tx);}catch(error){f.jobs=jobs;f.messages=messages;f.timestampUpdates=writes;f.inboxes.forEach((i,n)=>i.lastInboundAt=timestamps[n]);throw error;}
  },
};
Object.assign(globalThis,{__arovaInboxAtomicFixture:{db:fixtureDb}});
const stub=(source:string)=>"data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const hooks=registerHooks({resolve(specifier,context,nextResolve){
  if(specifier==="@/db")return{url:stub("export const db=globalThis.__arovaInboxAtomicFixture.db;"),shortCircuit:true};
  if(specifier==="next/server")return nextResolve("next/server.js",context);
  if(specifier.startsWith("@/"))return{url:new URL(specifier.slice(2)+".ts",new URL("../",import.meta.url)).href,shortCircuit:true};
  return nextResolve(specifier,context);
}});
test("inbox admission atomically claims the job, exact internal message reference and inbound timestamp",async()=>{
  try{
    const {NextRequest}=await import("next/server");
    const {POST}=await import("../app/api/inbox/[token]/route.ts");
    const request=(body:string)=>new NextRequest("https://fixture.invalid/api/inbox/synthetic-token",{method:"POST",headers:{"content-type":"application/json"},body});
    const send=(i:Inbox,messageId?:unknown,from:unknown=sender)=>POST(request(JSON.stringify({from,subject:"Fixture subject",text:"Fixture message",messageId})),{params:Promise.resolve({token:i.token})});
    const counts=()=>({jobs:f.jobs.length,messages:f.messages.length,timestamps:f.timestampUpdates});
    const unknown=request("not JSON");
    assert.equal((await POST(unknown,{params:Promise.resolve({token:"synthetic-wrong-token"})})).status,404);
    assert.equal(unknown.bodyUsed,false);
    f.failLookup=true;const unavailable=await send(a,"<lookup>");assert.equal(unavailable.status,503);assert.doesNotMatch(await unavailable.text(),/synthetic token-bearing lookup failure/);f.failLookup=false;
    const first=await send(a,"<fixture-id>",sender.toUpperCase());assert.equal(first.status,202);assert.deepEqual(await first.json(),{ok:true,queued:true,jobId:"synthetic-job-0"});
    assert.deepEqual(counts(),{jobs:1,messages:1,timestamps:1});
    assert.equal(f.jobs[0].idempotencyKey,`inbox:${inboxA}:<fixture-id>`);
    const payload=f.jobs[0].payload as {agentId:string;messageId:string};
    assert.equal(payload.agentId,agentA);assert.match(payload.messageId,/^[0-9a-f-]{36}$/i);assert.equal(payload.messageId,f.messages[0].id);
    assert.deepEqual([f.messages[0].workspaceId,f.messages[0].agentId,f.messages[0].content],[A,agentA,"[Fixture subject] Fixture message"]);
    const stamp=a.lastInboundAt;
    assert.deepEqual(await (await send(a,"<fixture-id>")).json(),{ok:true,queued:false,jobId:"synthetic-job-0"});
    assert.deepEqual(counts(),{jobs:1,messages:1,timestamps:1});assert.equal(a.lastInboundAt,stamp);
    assert.equal((await send(a2,"<fixture-id>")).status,202);
    assert.equal(f.jobs[1].idempotencyKey,`inbox:${inboxA2}:<fixture-id>`);assert.equal((f.jobs[1].payload as {messageId:string}).messageId,f.messages[1].id);
    assert.equal((await send(a,undefined)).status,202);assert.equal((await send(a,null)).status,202);
    assert.match(String(f.jobs[2].idempotencyKey),new RegExp("^inbox-request:"+inboxA+":"));
    assert.notEqual(f.jobs[2].idempotencyKey,f.jobs[3].idempotencyKey);
    const beforeInvalid=counts(),transactions=f.transactions;
    for(const invalid of [""," ","x".repeat(158),"bad\0id",12])assert.equal((await send(a,invalid)).status,400);
    assert.deepEqual(counts(),beforeInvalid);assert.equal(f.transactions,transactions);
    assert.equal((await send(a,"x".repeat(157))).status,202);assert.equal(String(f.jobs.at(-1)?.idempotencyKey).length,200);
    const beforeDenied=counts();
    a.allowedSenders=sender;assert.match((await (await send(a,"<malformed-list>")).json()).refused,/allow-list/);
    const prefix="x".repeat(120);a.allowedSenders=[prefix];assert.match((await (await send(a,"<long-sender>",prefix+"suffix")).json()).refused,/allow-list/);
    a.allowedSenders=[sender];a.agentId=agentB;assert.match((await (await send(a,"<foreign-seat>")).json()).refused,/paused or gone/);a.agentId=agentA;
    f.agents[0].status="PAUSED";assert.match((await (await send(a,"<paused-seat>")).json()).refused,/paused or gone/);f.agents[0].status="ACTIVE";
    assert.deepEqual(counts(),beforeDenied);
    const legacy={id:"legacy-synthetic-job",workspaceId:A,subjectId:agentA,kind:"inbox_message",idempotencyKey:`inbox:${inboxA}:<legacy>`,payload:{agentId:agentA}};
    f.jobs.push(legacy);const beforeLegacy=counts();
    assert.deepEqual(await (await send(a,"<legacy>")).json(),{ok:true,queued:false,jobId:legacy.id});assert.deepEqual(counts(),beforeLegacy);assert.deepEqual(f.jobs.find(j=>j.id===legacy.id),legacy);
    f.failStamp=true;const beforeFailure=counts(),lastInboundAt=a.lastInboundAt;
    const failed=await send(a,"<retry>");assert.equal(failed.status,503);assert.doesNotMatch(await failed.text(),/synthetic-inbox-secret|admission is no longer current/);
    assert.deepEqual(counts(),beforeFailure);assert.equal(a.lastInboundAt,lastInboundAt);
    f.failStamp=false;assert.equal((await send(a,"<retry>")).status,202);assert.equal((await (await send(a,"<retry>")).json()).queued,false);
    assert.deepEqual(counts(),{jobs:beforeFailure.jobs+1,messages:beforeFailure.messages+1,timestamps:beforeFailure.timestamps+1});
    assert.equal((f.jobs.at(-1)?.payload as {messageId:string}).messageId,f.messages.at(-1)?.id);
  }finally{hooks.deregister();}
});
