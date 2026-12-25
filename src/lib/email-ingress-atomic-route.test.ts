import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { registerHooks } from "node:module";
import { drizzle } from "drizzle-orm/pg-proxy";
import { encryptSecret } from "./credentials.ts";

const A="86000000-0000-4000-8000-000000000001",B="86000000-0000-4000-8000-000000000002";
const channelA="86000000-0000-4000-8000-000000000003",channelA2="86000000-0000-4000-8000-000000000004",channelB="86000000-0000-4000-8000-000000000005";
const teamA="86000000-0000-4000-8000-000000000006",teamA2="86000000-0000-4000-8000-000000000007",teamB="86000000-0000-4000-8000-000000000008";
const credA="86000000-0000-4000-8000-000000000009",credB="86000000-0000-4000-8000-00000000000a";
const at="2026-12-25 00:00:00+00",sender="synthetic-sender@example.invalid",label="Synthetic SMTP";
const key="c1".repeat(32);
type Channel={id:string;workspaceId:string;teamId:string;name:string;token:string;enabled:boolean};
const a:Channel={id:channelA,workspaceId:A,teamId:teamA,name:"Synthetic email A",token:"synthetic-email-secret-a",enabled:true};
const a2:Channel={id:channelA2,workspaceId:A,teamId:teamA2,name:"Synthetic email A2",token:"synthetic-email-secret-a2",enabled:true};
const b:Channel={id:channelB,workspaceId:B,teamId:teamB,name:"Synthetic email B",token:"synthetic-email-secret-b",enabled:true};
const envelope=(allowedSenders:unknown)=>encryptSecret(JSON.stringify({allowedSenders}),key);
const f={
  channels:[a,a2,b],
  teams:[{id:teamA,workspaceId:A},{id:teamA2,workspaceId:A},{id:teamB,workspaceId:B}],
  vault:[{id:credA,workspaceId:A,envelope:envelope([sender])},{id:credB,workspaceId:B,envelope:envelope(["other-synthetic@example.invalid"])}],
  channelReads:0,teamReads:0,vaultReads:0,transactions:0,failMessage:false,
  jobs:[] as Record<string,unknown>[],messages:[] as {workspaceId:string;teamId:string;params:unknown[]}[],
};
const query=async(scope:"root"|"transaction",sql:string,params:unknown[])=>{
  if(sql.includes('from "channels"')){
    assert.equal(scope,"root");f.channelReads++;
    assert.match(sql,/"channels"\."id" = \$1/);assert.match(sql,/"channels"\."kind" = \$2/);assert.match(sql,/"channels"\."enabled" = \$3/);
    assert.equal(params[1],"email");assert.equal(params[2],true);
    const c=f.channels.find(row=>row.id===params[0]&&row.enabled);
    return {rows:c?[[c.id,c.workspaceId,c.teamId,c.name,"email","recipient@example.invalid",c.token,c.enabled,label,null,null,null,0,0,null,at]]:[]};
  }
  if(sql.includes('from "teams"')){
    assert.equal(scope,"root");f.teamReads++;
    assert.match(sql,/"teams"\."id" = \$1/);assert.match(sql,/"teams"\."workspace_id" = \$2/);
    const t=f.teams.find(team=>team.id===params[0]&&team.workspaceId===params[1]);return {rows:t?[[t.id]]:[]};
  }
  if(sql.includes('from "credentials"')){
    assert.equal(scope,"root");f.vaultReads++;
    assert.match(sql,/"credentials"\."workspace_id" = \$1/);assert.match(sql,/"credentials"\."label" = \$2/);
    const v=f.vault.find(cred=>cred.workspaceId===params[0]&&params[1]===label);
    return {rows:v?[[v.id,v.workspaceId,"smtp",label,v.envelope,null,null,at]]:[]};
  }
  if(sql.startsWith('insert into "jobs"')){
    assert.equal(scope,"transaction","queue claim must use the same transaction as the visible message");
    assert.match(sql,/on conflict \("workspace_id","idempotency_key"\) do nothing/);
    const [workspaceId,kind,subjectId,payload,idempotencyKey,createdBy]=params;
    if(f.jobs.some(j=>j.workspaceId===workspaceId&&j.idempotencyKey===idempotencyKey))return {rows:[]};
    const id="synthetic-job-"+f.jobs.length;
    f.jobs.push({id,workspaceId,kind,subjectId,payload:JSON.parse(String(payload)),idempotencyKey,createdBy});
    return {rows:[[id]]};
  }
  if(sql.includes('from "jobs"')){
    assert.equal(scope,"transaction");assert.match(sql,/"jobs"\."workspace_id" = \$1/);assert.match(sql,/"jobs"\."idempotency_key" = \$2/);
    const existing=f.jobs.find(j=>j.workspaceId===params[0]&&j.idempotencyKey===params[1]);return {rows:existing?[[existing.id]]:[]};
  }
  if(sql.startsWith('insert into "messages"')){
    assert.equal(scope,"transaction");
    if(f.failMessage)throw Error("synthetic message persistence failure");
    f.messages.push({workspaceId:String(params[0]),teamId:String(params[1]),params});return {rows:[]};
  }
  throw Error("Unexpected synthetic email query");
};
const db=drizzle((sql,params)=>query("root",sql,params));
const tx=drizzle((sql,params)=>query("transaction",sql,params));
const fixtureDb={
  select:db.select.bind(db),insert:db.insert.bind(db),
  transaction:async(run:(executor:typeof tx)=>Promise<unknown>)=>{
    f.transactions++;
    const jobs=[...f.jobs],messages=[...f.messages];
    try{return await run(tx);}
    catch(error){f.jobs=jobs;f.messages=messages;throw error;}
  },
};
Object.assign(globalThis,{__arovaEmailIngressFixture:{db:fixtureDb}});
const stub=(source:string)=>"data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const hooks=registerHooks({
  resolve(specifier,context,nextResolve){
    if(specifier==="@/db")return{url:stub("export const db=globalThis.__arovaEmailIngressFixture.db;"),shortCircuit:true};
    if(specifier==="next/server")return nextResolve("next/server.js",context);
    if(specifier.startsWith("@/"))return{url:new URL(specifier.slice(2)+".ts",new URL("../",import.meta.url)).href,shortCircuit:true};
    return nextResolve(specifier,context);
  },
});
test("normalized email verifies exact bytes and scoped admission, then claims one message with its durable job",async()=>{
  process.env.CREDENTIAL_ENCRYPTION_KEY=key;
  try{
    const {NextRequest}=await import("next/server");
    const {POST}=await import("../app/api/channels/email-inbound/route.ts");
    const bytes=(c:Channel,messageId?:unknown,from=sender)=>new TextEncoder().encode("\uFEFF"+JSON.stringify({channelId:c.id,from,text:"synthetic café mail",messageId}));
    const request=(body:Uint8Array<ArrayBuffer>,secret?:string)=>new NextRequest("https://fixture.invalid/api/channels/email-inbound",{method:"POST",body,headers:{"content-type":"application/json",...(secret?{"x-arova-signature":"sha256="+createHmac("sha256",secret).update(body).digest("hex")}: {})}});
    const send=(c:Channel,id?:unknown,from=sender,secret=c.token)=>POST(request(bytes(c,id,from),secret));
    const stats=()=>({jobs:f.jobs.length,messages:f.messages.length,transactions:f.transactions});
    assert.equal((await POST(request(bytes(a,"<no-signature>")))).status,401);assert.equal(f.channelReads,0);
    const wrong=await send(a,"<wrong-signature>",sender,"synthetic-wrong-secret");assert.equal(wrong.status,401);
    const unknown=await send({...a,id:"86000000-0000-4000-8000-0000000000ff"},"<unknown>");assert.equal(unknown.status,401);
    assert.deepEqual(await wrong.json(),await unknown.json());assert.equal(f.teamReads,0);assert.equal(f.vaultReads,0);assert.deepEqual(stats(),{jobs:0,messages:0,transactions:0});
    const first=await send(a,"<fixture-id>",sender.toUpperCase());assert.equal(first.status,202);
    assert.deepEqual(await first.json(),{ok:true,queued:true,jobId:"synthetic-job-0"});
    assert.deepEqual([f.messages[0].workspaceId,f.messages[0].teamId],[A,teamA]);
    assert.equal(f.jobs[0].idempotencyKey,`email:${channelA}:<fixture-id>`);assert.equal((f.jobs[0].payload as Record<string,unknown>).key,f.jobs[0].idempotencyKey);
    assert.deepEqual(await (await send(a,"<fixture-id>")).json(),{ok:true,queued:false,jobId:"synthetic-job-0"});
    assert.equal(f.messages.length,1);
    const next=await send(a2,"<fixture-id>");assert.equal(next.status,202);
    assert.equal(f.jobs[1].idempotencyKey,`email:${channelA2}:<fixture-id>`);assert.equal((f.jobs[1].payload as Record<string,unknown>).key,f.jobs[1].idempotencyKey);
    // Missing and null IDs are distinct; no inferred content identity.
    assert.equal((await send(a,undefined)).status,202);assert.equal((await send(a,null)).status,202);
    assert.equal(f.jobs.length,4);assert.equal(f.messages.length,4);
    assert.match(String(f.jobs[2].idempotencyKey),new RegExp("^email-request:"+channelA+":"));
    assert.notEqual(f.jobs[2].idempotencyKey,f.jobs[3].idempotencyKey);
    const beforeInvalid=stats();
    for(const id of ["","   ","bad\0id","x".repeat(158)])assert.equal((await send(a,id)).status,400);
    assert.deepEqual(stats(),beforeInvalid);
    assert.equal((await send(a,"x".repeat(157))).status,202);assert.equal(String(f.jobs.at(-1)?.idempotencyKey).length,200);
    const beforeDenied=stats();
    const foreignSender=await send(b,"<foreign-credential>");assert.match((await foreignSender.json()).refused,/allow-list/);
    a.teamId=teamB;const foreignTeam=await send(a,"<foreign-team>");assert.match((await foreignTeam.json()).refused,/no organisation/);a.teamId=teamA;
    f.vault[0].envelope=envelope(sender);assert.match((await (await send(a,"<invalid-list>")).json()).refused,/allow-list/);
    f.vault[0].envelope="synthetic-malformed-envelope";const unavailable=await send(a,"<unreadable-vault>");assert.equal(unavailable.status,503);assert.doesNotMatch(await unavailable.text(),/synthetic-malformed-envelope|credential envelope/);
    f.vault[0].envelope=envelope([sender]);assert.deepEqual(stats(),beforeDenied);
    // A preexisting claim uses its old payload key; do not mutate it or recreate its message.
    const legacy={id:"legacy-synthetic-job",workspaceId:A,subjectId:channelA,kind:"trigger_brief",idempotencyKey:"email:"+channelA+":<legacy>",payload:{key:"email:<legacy>"}};
    f.jobs.push(legacy);const priorMessageCount=f.messages.length;
    assert.deepEqual(await (await send(a,"<legacy>")).json(),{ok:true,queued:false,jobId:legacy.id});
    assert.equal(f.messages.length,priorMessageCount);assert.deepEqual(f.jobs.find(j=>j.id===legacy.id),legacy);
    f.failMessage=true;const beforeFailure={jobs:f.jobs.length,messages:f.messages.length};
    const failed=await send(a,"<retry>");assert.equal(failed.status,503);assert.doesNotMatch(await failed.text(),/synthetic message persistence failure/);
    assert.deepEqual({jobs:f.jobs.length,messages:f.messages.length},beforeFailure);
    f.failMessage=false;assert.equal((await send(a,"<retry>")).status,202);
    assert.equal((await (await send(a,"<retry>")).json()).queued,false);
    assert.deepEqual({jobs:f.jobs.length,messages:f.messages.length},{jobs:beforeFailure.jobs+1,messages:beforeFailure.messages+1});
  }finally{hooks.deregister();delete process.env.CREDENTIAL_ENCRYPTION_KEY;}
});
