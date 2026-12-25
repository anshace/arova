import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { registerHooks } from "node:module";
import { drizzle } from "drizzle-orm/pg-proxy";
import { SLACK_CONNECTION_CANDIDATE_LIMIT } from "./channels/slack-connection-selection.ts";

const A="85000000-0000-4000-8000-000000000001",B="85000000-0000-4000-8000-000000000002";
const cA="85000000-0000-4000-8000-000000000003",cB="85000000-0000-4000-8000-000000000004";
const teamA="85000000-0000-4000-8000-000000000005",teamB="85000000-0000-4000-8000-000000000006";
const secretA="fixture-slack-secret-one",secretB="fixture-slack-secret-two",externalId="T-fixture-shared";
const at="2026-12-25 00:00:00+00";
type Connection={id:string;workspaceId:string;teamId:string|null;name:string;externalId:string;enabled:boolean;envelope:string;secret:string;allowedSenders:unknown};
const rows:Connection[]=[
  {id:cA,workspaceId:A,teamId:teamA,name:"Fixture first",externalId,enabled:true,envelope:"fixture-envelope-A",secret:secretA,allowedSenders:["U-first"]},
  {id:cB,workspaceId:B,teamId:teamB,name:"Fixture second",externalId,enabled:true,envelope:"fixture-envelope-B",secret:secretB,allowedSenders:["U-second"]},
];
const f={
  connections:rows,
  events:new Map<string,{id:string;connectionId:string;payloadHash:string;status:string}>(),
  jobs:[] as Record<string,unknown>[], lookups:0, decrypts:0, teamReads:0, connectionWrites:0,
  failLookup:false, failEnqueue:false, failStatus:false, transactions:0, lastLimit:0,
};
const fixtureTeams=[{id:teamA,workspaceId:A},{id:teamB,workspaceId:B}];
const query=async(scope:"root"|"transaction",sql:string,params:unknown[])=>{
  if(sql.includes('from "channel_connections"')){
    assert.equal(scope,"root");
    f.lookups++;
    assert.match(sql,/"channel_connections"\."kind" = \$1/);assert.match(sql,/"channel_connections"\."external_id" = \$2/);
    assert.equal(params[0],"slack");
    if(f.failLookup)throw Error("synthetic lookup failure");
    const enabled=sql.includes('"channel_connections"."enabled" =');
    assert.equal(enabled,true,"candidate admission must select enabled mappings only");
    assert.match(sql,/order by "channel_connections"\."id" asc/);
    let found=f.connections.filter(c=>c.externalId===params[1]&&(!enabled||c.enabled));
    const limit=Number(params.at(-1));f.lastLimit=limit;if(Number.isInteger(limit)&&limit>0)found=found.slice(0,limit);
    return {rows:found.map(c=>[c.id,c.workspaceId,"slack",c.name,c.envelope,c.externalId,JSON.stringify(c.allowedSenders),c.teamId,c.enabled,null,at])};
  }
  if(sql.includes('from "teams"')){
    assert.equal(scope,"root");
    f.teamReads++;
    assert.match(sql,/"teams"\."id" = \$1/);assert.match(sql,/"teams"\."workspace_id" = \$2/);
    const team=fixtureTeams.find(t=>t.id===params[0]&&t.workspaceId===params[1]);return {rows:team?[[team.id]]:[]};
  }
  if(sql.startsWith('insert into "channel_events"')){
    assert.equal(scope,"transaction","event claim must be part of durable admission");
    assert.match(sql,/on conflict \("connection_id","external_id"\) do nothing/);
    const [connectionId,eventId,payloadHash,status]=params.map(String);const key=connectionId+":"+eventId;
    if(f.events.has(key))return {rows:[]};
    const row={id:"event-"+f.events.size,connectionId,payloadHash,status};f.events.set(key,row);return {rows:[[row.id]]};
  }
  if(sql.startsWith('update "channel_events"')){
    assert.equal(scope,"transaction");
    if(f.failStatus&&params[0]==="QUEUED")throw Error("synthetic status failure");
    for(const row of f.events.values())if(row.id===params[1])row.status=String(params[0]);
    return {rows:[]};
  }
  if(sql.startsWith('update "channel_connections"')){assert.equal(scope,"transaction");f.connectionWrites++;return {rows:[]};}
  if(sql.startsWith('insert into "jobs"')){
    assert.equal(scope,"transaction","actual queue claim must share the event transaction");
    if(f.failEnqueue)throw Error("synthetic enqueue failure");
    assert.match(sql,/on conflict \("workspace_id","idempotency_key"\) do nothing/);
    const [workspaceId,kind,subjectId,payload,idempotencyKey,createdBy]=params;
    if(f.jobs.some(j=>j.workspaceId===workspaceId&&j.idempotencyKey===idempotencyKey))return {rows:[]};
    const id="synthetic-job-"+f.jobs.length;
    f.jobs.push({id,workspaceId,kind,subjectId,payload:JSON.parse(String(payload)),idempotencyKey,createdBy});
    return {rows:[[id]]};
  }
  if(sql.includes('from "jobs"')){
    assert.equal(scope,"transaction");
    const existing=f.jobs.find(j=>j.workspaceId===params[0]&&j.idempotencyKey===params[1]);
    return {rows:existing?[[existing.id]]:[]};
  }
  throw Error("Unexpected synthetic Slack ingress query");
};
const db=drizzle((sql,params)=>query("root",sql,params));
const tx=drizzle((sql,params)=>query("transaction",sql,params));
const fixtureDb={
  select:db.select.bind(db),insert:db.insert.bind(db),update:db.update.bind(db),
  transaction:async(run:(executor:typeof tx)=>Promise<unknown>)=>{
    f.transactions++;
    // pg-proxy supplies synthetic SQL results; model rollback for these local state assertions.
    // The full real PostgreSQL transaction/constraint behavior is verified separately.
    const events=new Map([...f.events].map(([key,row])=>[key,{...row}]));
    const jobs=[...f.jobs],connectionWrites=f.connectionWrites;
    try{return await run(tx);}
    catch(error){f.events=events;f.jobs=jobs;f.connectionWrites=connectionWrites;throw error;}
  },
};
Object.assign(globalThis,{__arovaSlackSelectionFixture:{f,db:fixtureDb}});
const stub=(source:string)=>"data:text/javascript;base64,"+Buffer.from(source).toString("base64");
const hooks=registerHooks({
  resolve(specifier,context,nextResolve){
    if(specifier==="@/db")return{url:stub("export const db=globalThis.__arovaSlackSelectionFixture.db;"),shortCircuit:true};
    if(specifier==="@/lib/credentials")return{url:stub(`export const decryptSecret=(envelope)=>{const f=globalThis.__arovaSlackSelectionFixture.f;f.decrypts++;const c=f.connections.find(x=>x.envelope===envelope);if(!c||envelope==="fixture-unreadable-envelope")throw Error("synthetic unreadable envelope");return JSON.stringify({signingSecret:c.secret,botToken:"fixture-unused-bot"});};`),shortCircuit:true};
    if(specifier==="next/server")return nextResolve("next/server.js",context);
    if(specifier.startsWith("@/"))return{url:new URL(specifier.slice(2)+".ts",new URL("../",import.meta.url)).href,shortCircuit:true};
    return nextResolve(specifier,context);
  },
});
const mention=(id:string,user="U-second",team=externalId)=>JSON.stringify({team_id:team,event_id:id,event:{type:"app_mention",channel:"C-fixture",user,text:"<@Ubot> fixture café ⚓"}});
const challenge=JSON.stringify({team_id:externalId,type:"url_verification",challenge:"fixture-challenge"});
const signed=(body:string|Uint8Array,secret:string,ageSeconds=0)=>{
  const timestamp=String(Math.floor(Date.now()/1000)-ageSeconds);
  const signature="v0="+createHmac("sha256",secret).update("v0:"+timestamp+":").update(body).digest("hex");
  return {"x-slack-request-timestamp":timestamp,"x-slack-signature":signature};
};
test("actual Slack signed ingress chooses exactly the verified enabled mapping and preserves challenge/sender scope without cross-workspace work",async()=>{
  try{
    const {NextRequest}=await import("next/server");
    const {POST}=await import("../app/api/channels/slack/route.ts");
    const request=(body:string|Uint8Array<ArrayBuffer>,secret?:string,extra:Record<string,string>={},age=0)=>new NextRequest("https://fixture.invalid/api/channels/slack",{method:"POST",headers:{"content-type":"application/json",...(secret?signed(body,secret,age):{}),...extra},body});
    // Regression: the first row belongs to another configured app with the same provider team.
    const good=await POST(request(mention("evt-second"),secretB));assert.equal(good.status,202,"second independently verified enabled mapping must be selected");
    assert.deepEqual([f.jobs[0].workspaceId,f.jobs[0].subjectId],[B,teamB]);
    assert.equal((f.jobs[0].payload as {slack:{connectionId:string}}).slack.connectionId,cB);
    assert.equal(f.events.get(cB+":evt-second")?.status,"QUEUED");
    const eventKey=(connection:string,eventId:string)=>`slack:${connection}:${createHash("sha256").update(eventId,"utf8").digest("hex")}`;
    assert.equal(f.jobs[0].idempotencyKey,eventKey(cB,"evt-second"));
    assert.equal(f.events.get(cB+":evt-second")?.payloadHash,createHash("sha256").update(mention("evt-second")).digest("hex"));
    assert.equal((await (await POST(request(mention("evt-second"),secretB))).json()).duplicate,true);
    assert.equal(f.jobs.length,1,"same selected connection's event claim remains idempotent");
    // Sender U-first is allowed by a different app, not the one that verified.
    const deniedSender=await POST(request(mention("evt-denied","U-first"),secretB));assert.match((await deniedSender.json()).refused,/allow-list/);
    assert.equal(f.events.get(cB+":evt-denied")?.status,"REFUSED");assert.equal(f.jobs.length,1);
    const first=await POST(request(mention("evt-first","U-first"),secretA));assert.equal(first.status,202);
    assert.deepEqual([f.jobs[1].workspaceId,f.jobs[1].subjectId],[A,teamA]);
    const counts={jobs:f.jobs.length,events:f.events.size};
    const beforeChallenge=f.transactions;
    const signedChallenge=await POST(request(challenge,secretB));assert.deepEqual(await signedChallenge.json(),{challenge:"fixture-challenge"});
    const bom=Uint8Array.from([0xef,0xbb,0xbf,...Buffer.from(challenge,"utf8")]);
    const bytesChallenge=await POST(request(bom,secretB));assert.deepEqual(await bytesChallenge.json(),{challenge:"fixture-challenge"},"verify exact retained bytes");
    assert.deepEqual({jobs:f.jobs.length,events:f.events.size},counts);
    assert.equal(f.transactions,beforeChallenge,"signed challenge must not start durable admission");
    // Ambiguous matching signatures and candidate overflow must not pick a first row.
    f.connections.push({...rows[1],id:"duplicate",workspaceId:A,teamId:teamA,envelope:"fixture-envelope-duplicate"});
    const ambiguous=await POST(request(challenge,secretB));assert.equal(ambiguous.status,401);assert.equal((await ambiguous.json()).challenge,undefined);
    assert.deepEqual({jobs:f.jobs.length,events:f.events.size},counts);
    f.connections.pop();
    const original=[...f.connections];f.connections=[rows[1],...Array.from({length:SLACK_CONNECTION_CANDIDATE_LIMIT},(_,i)=>({...rows[0],id:"overflow-"+i,envelope:"fixture-overflow-"+i,secret:"fixture-wrong-"+i}))];
    const reads=f.decrypts;
    assert.equal((await POST(request(challenge,secretB))).status,401);
    assert.equal(f.lastLimit,SLACK_CONNECTION_CANDIDATE_LIMIT+1);assert.equal(f.decrypts,reads,"overflow rejects before attempting a truncated set");
    f.connections=original;
    const missing=request(challenge);const missingReads=f.lookups;
    assert.equal((await POST(missing)).status,401);assert.equal(f.lookups,missingReads);
    assert.equal((await POST(request("not JSON"))).status,400,"preserve bounded signed-body admission before credential selection");
    assert.equal(f.lookups,missingReads);
    assert.equal((await POST(request(mention("evt-stale"),secretB,{},600))).status,401);
    assert.equal((await POST(request(mention("evt-tampered")+" ",undefined,signed(mention("evt-tampered"),secretB)))).status,401);
    assert.equal((await POST(request(mention("evt-wrong"),"fixture-wrong-secret"))).status,401);
    assert.equal((await POST(request(mention("evt-foreign-provider","U-second","T-unknown"),secretB))).status,401);
    rows[1].enabled=false;
    assert.equal((await POST(request(challenge,secretB))).status,401);
    rows[1].enabled=true;
    f.failLookup=true;
    const unavailable=await POST(request(challenge,secretB));
    assert.equal(unavailable.status,503);assert.doesNotMatch(await unavailable.text(),/synthetic lookup failure|fixture-signing|fixture-envelope/);
    f.failLookup=false;
    // A corrupted/unreadable other mapping cannot authenticate or mask the one valid signature.
    rows[0].envelope="fixture-unreadable-envelope";
    assert.equal((await POST(request(challenge,secretB))).status,200);
    rows[0].envelope="fixture-envelope-A";
    rows[1].teamId=teamA;
    const foreign=await POST(request(mention("evt-foreign-team"),secretB));assert.match((await foreign.json()).refused,/no organisation/);
    rows[1].teamId=teamB;
    rows[1].allowedSenders="U-second-extra"; // malformed stored non-array must fail exact allowlist
    const malformed=await POST(request(mention("evt-malformed-list"),secretB));assert.match((await malformed.json()).refused,/allow-list/);
    assert.equal(f.jobs.length,counts.jobs);assert.equal(f.events.size,counts.events+1);
    rows[1].allowedSenders=["U-second"];
    const before={jobs:f.jobs.length,events:f.events.size,writes:f.connectionWrites};
    for(const [flag,event] of [["failEnqueue","evt-enqueue-failure"],["failStatus","evt-status-failure"]] as const){
      f[flag]=true;
      const failed=await POST(request(mention(event),secretB));assert.equal(failed.status,503);
      assert.doesNotMatch(await failed.text(),/synthetic .* failure|fixture-slack-secret/);
      assert.deepEqual({jobs:f.jobs.length,events:f.events.size,writes:f.connectionWrites},before);
      assert.equal(f.events.has(cB+":"+event),false);
      f[flag]=false;
    }
    const retry=await POST(request(mention("evt-enqueue-failure"),secretB));assert.equal(retry.status,202);
    assert.equal((await (await POST(request(mention("evt-enqueue-failure"),secretB))).json()).duplicate,true);
    const distinct=await POST(request(mention("evt-status-failure"),secretB));assert.equal(distinct.status,202);
    assert.equal(f.jobs.filter(j=>j.idempotencyKey===eventKey(cB,"evt-enqueue-failure")).length,1);
    assert.equal(f.jobs.filter(j=>j.idempotencyKey===eventKey(cB,"evt-status-failure")).length,1);
    assert.equal(f.jobs.length,before.jobs+2);assert.equal(f.events.size,before.events+2);
    const legacy={id:"fixture-legacy",connectionId:cB,payloadHash:"fixture-legacy-hash",status:"RECEIVED"};
    f.events.set(cB+":evt-legacy",legacy);
    assert.deepEqual(await (await POST(request(mention("evt-legacy"),secretB))).json(),{ok:true,duplicate:true});
    assert.deepEqual(f.events.get(cB+":evt-legacy"),legacy,"preexisting claim is not replayed or rewritten");
    assert.equal(f.jobs.length,before.jobs+2);
  }finally{hooks.deregister();}
});
