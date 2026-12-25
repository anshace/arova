import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { drizzle } from "drizzle-orm/pg-proxy";

const A="84000000-0000-4000-8000-000000000001",B="84000000-0000-4000-8000-000000000002";
const channelA="84000000-0000-4000-8000-000000000003",channelB="84000000-0000-4000-8000-000000000004";
const teamA="84000000-0000-4000-8000-000000000005",teamB="84000000-0000-4000-8000-000000000006";
const chat=12345, secretA="fixture-telegram-first-credential", secretB="fixture-telegram-second-credential";
const at="2026-12-25 00:00:00+00";
const f={
  rows:[
    {id:channelA,workspaceId:A,teamId:teamA,name:"Fixture first",kind:"telegram",target:String(chat),token:secretA,enabled:true},
    {id:channelB,workspaceId:B,teamId:teamB,name:"Fixture second",kind:"telegram",target:String(chat),token:secretB,enabled:true},
  ] as {id:string;workspaceId:string;teamId:string|null;name:string;kind:string;target:string;token:string;enabled:boolean}[],
  teams:[{id:teamA,workspaceId:A},{id:teamB,workspaceId:B}],
  queries:0,teamReads:0,inserted:[] as {workspace:string;team:string;params:unknown[]}[],jobs:[] as Record<string,unknown>[],
  forceDuplicate:false,failLookup:false,transactions:0,
};
const query=async(scope:"root"|"transaction",sql:string,params:unknown[])=>{
  if(sql.includes('from "channels"')){
    assert.equal(scope,"root");
    f.queries++;
    assert.match(sql,/"channels"\."kind" = \$1/);
    assert.match(sql,/"channels"\."token" = \$2/);
    assert.match(sql,/"channels"\."enabled" = \$3/);
    assert.doesNotMatch(sql,/"channels"\."target" = /,"do not pick an arbitrary matching chat before verifying credentials");
    assert.equal(params[0],"telegram");assert.equal(params[2],true);
    if(f.failLookup)throw Error("synthetic driver error with credential-like fixture text");
    let rows=f.rows.filter(c=>c.kind===params[0]&&c.token===params[1]&&c.enabled===params[2]);
    if(f.forceDuplicate&&rows.length)rows=[rows[0],{...rows[0],id:channelA}];
    return {rows:rows.map(c=>[c.id,c.workspaceId,c.teamId,c.name,c.kind,c.target,c.token,c.enabled,null,null,null,null,0,0,null,at])};
  }
  if(sql.includes('from "teams"')){
    assert.equal(scope,"root");
    f.teamReads++;
    assert.match(sql,/"teams"\."id" = \$1/);assert.match(sql,/"teams"\."workspace_id" = \$2/);
    const row=f.teams.find(t=>t.id===params[0]&&t.workspaceId===params[1]);return {rows:row?[[row.id]]:[]};
  }
  if(sql.startsWith('insert into "jobs"')){
    assert.equal(scope,"transaction","the actual queue claim must share the message transaction");
    assert.match(sql,/on conflict \("workspace_id","idempotency_key"\) do nothing/);
    const [workspaceId,kind,subjectId,payload,idempotencyKey,createdBy]=params;
    if(f.jobs.some(j=>j.workspaceId===workspaceId&&j.idempotencyKey===idempotencyKey))return {rows:[]};
    const id="synthetic-job-"+f.jobs.length;
    f.jobs.push({id,workspaceId,kind,subjectId,payload:JSON.parse(String(payload)),idempotencyKey,createdBy});
    return {rows:[[id]]};
  }
  if(sql.includes('from "jobs"')){
    assert.equal(scope,"transaction","the deduplicated claim must be looked up through the same transaction");
    assert.match(sql,/"jobs"\."workspace_id" = \$1/);assert.match(sql,/"jobs"\."idempotency_key" = \$2/);
    const existing=f.jobs.find(j=>j.workspaceId===params[0]&&j.idempotencyKey===params[1]);
    return {rows:existing?[[existing.id]]:[]};
  }
  if(sql.startsWith('insert into "messages"')){
    assert.equal(scope,"transaction");
    assert.match(sql,/"workspace_id"/);assert.match(sql,/"team_id"/);
    f.inserted.push({workspace:String(params[0]),team:String(params[1]),params});
    return {rows:[]};
  }
  throw Error("Unexpected query in synthetic Telegram route");
};
const db=drizzle((sql,params)=>query("root",sql,params));
const tx=drizzle((sql,params)=>query("transaction",sql,params));
const fixtureDb={select:db.select.bind(db),insert:db.insert.bind(db),transaction:async(run:(executor:typeof tx)=>Promise<unknown>)=>{f.transactions++;return run(tx);}};
Object.assign(globalThis,{__arovaTelegramIngressFixture:{f,db:fixtureDb}});
const stub=(source:string)=>"data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const hooks=registerHooks({
  resolve(specifier,context,nextResolve){
    if(specifier==="@/db")return{url:stub("export const db=globalThis.__arovaTelegramIngressFixture.db;"),shortCircuit:true};
    if(specifier==="next/server")return nextResolve("next/server.js",context);
    if(specifier.startsWith("@/"))return{url:new URL(specifier.slice(2)+".ts",new URL("../",import.meta.url)).href,shortCircuit:true};
    return nextResolve(specifier,context);
  },
});
test("actual Telegram ingress selects the exact credential and scoped chat/team; rejects ambiguity and malformed admission before work",async()=>{
  try{
    const {NextRequest}=await import("next/server");
    const {POST}=await import("../app/api/channels/telegram/route.ts");
    const update=(id:number|string=chat)=>JSON.stringify({update_id:7,message:{chat:{id},text:"/fixture brief"}});
    const request=(secret?:string,body=update())=>new NextRequest("https://fixture.invalid/api/channels/telegram",{method:"POST",headers:{"content-type":"application/json",...(secret?{"x-telegram-bot-api-secret-token":secret}:{})},body});
    for(const secret of [undefined,"wrong-fixture-secret"]){
      const req=request(secret,"not JSON");const res=await POST(req);assert.equal(res.status,401);assert.equal(req.bodyUsed,false);
      assert.match((await res.json()).error,/did not verify/);
    }
    assert.equal(f.queries,1,"missing credential does not query the database");assert.equal(f.teamReads,0);assert.equal(f.jobs.length,0);assert.equal(f.inserted.length,0);
    f.forceDuplicate=true;
    const duplicate=request(secretB,"not JSON");assert.equal((await POST(duplicate)).status,401);assert.equal(duplicate.bodyUsed,false);f.forceDuplicate=false;
    f.rows[1].enabled=false;
    const disabled=request(secretB,"not JSON");assert.equal((await POST(disabled)).status,401);assert.equal(disabled.bodyUsed,false);f.rows[1].enabled=true;
    f.failLookup=true;
    const broken=request(secretB,"not JSON");const unavailable=await POST(broken);assert.equal(unavailable.status,503);assert.equal(broken.bodyUsed,false);
    assert.doesNotMatch(await unavailable.text(),/fixture-second-credential|synthetic driver error/);f.failLookup=false;
    assert.equal((await POST(request(secretB,update(chat+1)))).status,401);
    assert.equal(f.teamReads,0);assert.equal(f.jobs.length,0);assert.equal(f.inserted.length,0);

    // Both channels carry the same Telegram chat, but only the second connection's verified
    // header may choose its workspace and team. No first-match assumption.
    const tooLarge=request(secretB, " ".repeat(1024*1024+1));assert.equal((await POST(tooLarge)).status,413);
    assert.equal(f.transactions,0);
    const second=await POST(request(secretB));
    assert.equal(second.status,202);assert.equal((await second.json()).queued,true);
    assert.deepEqual([f.inserted[0].workspace,f.inserted[0].team],[B,teamB]);
    assert.deepEqual([f.jobs[0].workspaceId,f.jobs[0].subjectId],[B,channelB]);
    assert.equal((f.jobs[0].payload as Record<string,unknown>).teamId,teamB);
    assert.equal(f.jobs[0].idempotencyKey,`telegram:${channelB}:7`);
    assert.equal((f.jobs[0].payload as Record<string,unknown>).key,f.jobs[0].idempotencyKey);
    const repeated=await POST(request(secretB));assert.equal(repeated.status,202);
    assert.deepEqual(await repeated.json(),{ok:true,queued:false,jobId:"synthetic-job-0"});
    assert.equal(f.jobs.length,1);assert.equal(f.inserted.length,1,"redelivery creates no additional visible message");
    const beforeInvalid=f.transactions;
    for(const update_id of [undefined,null,0,-1,1.5,"7",Number.MAX_SAFE_INTEGER+1]){
      const invalid=await POST(request(secretB,JSON.stringify({update_id,message:{chat:{id:chat},text:"fixture"}})));
      assert.equal(invalid.status,400);
    }
    assert.equal(f.transactions,beforeInvalid,"invalid actionable update_id is rejected before mutations");
    const first=await POST(request(secretA,update(String(chat))));
    assert.equal(first.status,202);
    assert.deepEqual([f.inserted[1].workspace,f.inserted[1].team],[A,teamA]);
    assert.deepEqual([f.jobs[1].workspaceId,f.jobs[1].subjectId],[A,channelA]);
    assert.equal((f.jobs[1].payload as Record<string,unknown>).key,f.jobs[1].idempotencyKey);

    f.rows[1].teamId=teamA; // malformed stored cross-workspace team pointer
    const foreign=await POST(request(secretB));assert.match((await foreign.json()).refused,/no organisation/);
    f.rows[1].teamId=null;
    const absent=await POST(request(secretB));assert.match((await absent.json()).refused,/no organisation/);
    f.rows[1].teamId=teamB;
    const ignored=await POST(request(secretB,'{"update_id":8}'));assert.equal((await ignored.json()).ignored,true);
    const malformed=await POST(request(secretB,JSON.stringify({message:{chat:{id:[chat]},text:"fixture"}})));assert.equal((await malformed.json()).ignored,true);
    assert.equal(f.jobs.length,2);assert.equal(f.inserted.length,2);
  }finally{hooks.deregister();}
});
