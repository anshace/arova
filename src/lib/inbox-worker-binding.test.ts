import { test } from "node:test";
import assert from "node:assert/strict";
import { drizzle } from "drizzle-orm/pg-proxy";
import { runBoundInboxJob, type InboxJobClaim } from "./inbox-worker-binding.ts";
import type { Reply, Turn } from "./board-core.ts";

const ws="88000000-0000-4000-8000-000000000001",foreign="88000000-0000-4000-8000-000000000002";
const seat="88000000-0000-4000-8000-000000000003",otherSeat="88000000-0000-4000-8000-000000000004";
const target="88000000-0000-4000-8000-000000000010",lower="88000000-0000-4000-8000-00000000000f",higher="88000000-0000-4000-8000-000000000011";
const jobId="88000000-0000-4000-8000-000000000020",claim:InboxJobClaim={jobId,workspaceId:ws,workerId:"fixture-worker",attempt:2};
const time="2026-12-25 00:00:00.123456+00";
const reply:Reply={content:"Synthetic answer",kind:"message",metadata:{provider:"fixture"}};
const refs={agentId:seat,messageId:target};
type Row={id:string;workspaceId:string;agentId:string;role:string;content:string;kind:string;createdAt:string};
function fixture(options:{paused?:boolean;missing?:boolean;loseBeforeDispatch?:boolean;failInsert?:boolean;lostSuccessAck?:boolean;failUncertainWrite?:boolean;failSuccessWrite?:boolean}={}){
  const job={id:jobId,workspaceId:ws,kind:"inbox_message",status:"RUNNING",workerId:claim.workerId,attempts:claim.attempt,lastError:null as string|null};
  const rows:Row[]=[
    {id:lower,workspaceId:ws,agentId:seat,role:"assistant",content:"same-time prior",kind:"message",createdAt:time},
    {id:target,workspaceId:ws,agentId:seat,role:"user",content:"exact admitted ask",kind:"message",createdAt:time},
    {id:higher,workspaceId:ws,agentId:seat,role:"user",content:"later same-time ask",kind:"message",createdAt:time},
    {id:"88000000-0000-4000-8000-00000000000e",workspaceId:ws,agentId:seat,role:"user",content:"older microsecond",kind:"message",createdAt:"2026-12-25 00:00:00.123455+00"},
    {id:"88000000-0000-4000-8000-000000000012",workspaceId:ws,agentId:seat,role:"user",content:"later microsecond",kind:"message",createdAt:"2026-12-25 00:00:00.123457+00"},
    {id:"88000000-0000-4000-8000-000000000013",workspaceId:foreign,agentId:seat,role:"user",content:"foreign",kind:"message",createdAt:"2026-12-25 00:00:00.123455+00"},
    {id:"88000000-0000-4000-8000-000000000014",workspaceId:ws,agentId:otherSeat,role:"user",content:"other seat",kind:"message",createdAt:"2026-12-25 00:00:00.123455+00"},
  ];
  let claimReads=0,seatReads=0,dispatches=0;
  const replies:Record<string,unknown>[]=[];
  const owns=(params:unknown[])=>{
    assert.deepEqual(params,[jobId,ws,"inbox_message","RUNNING",claim.workerId,claim.attempt]);
    return job.status==="RUNNING"&&job.workerId===claim.workerId&&job.attempts===claim.attempt;
  };
  const proxy=drizzle(async(sql,params)=>{
    if(sql.includes('from "jobs"')){
      claimReads++;if(options.loseBeforeDispatch&&claimReads===2)job.workerId="other-worker";
      return {rows:owns(params.slice(0,-1))?[[job.id]]:[]};
    }
    if(sql.includes('from "agents"')){
      seatReads++;
      assert.deepEqual(params,[seat,ws,"ACTIVE",1]);assert.match(sql,/"agents"\."deleted_at" is null/);
      return {rows:options.paused?[]:[[seat,ws,null,null,"Synthetic seat","Fixture role","","sparkles","violet","ACTIVE","auto",null,time,null]]};
    }
    if(sql.includes('from "messages"')&&sql.includes("order by")){
      assert.match(sql,/\("messages"\."created_at", "messages"\."id"\) < \(select "created_at", "id" from "messages"/);
      assert.match(sql,/order by "messages"\."created_at" desc, "messages"\."id" desc/);
      assert.deepEqual(params,[ws,seat,target,ws,seat,"user","message",1,63]);
      if(options.missing)return {rows:[]};
      const t=rows.find(row=>row.id===target)!;
      const prior=rows.filter(row=>row.workspaceId===ws&&row.agentId===seat&&(row.createdAt<t.createdAt||row.createdAt===t.createdAt&&row.id<t.id))
        .sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id)).slice(0,63);
      return {rows:prior.map(row=>[row.role,row.content,row.kind])};
    }
    if(sql.includes('from "messages"')){
      assert.deepEqual(params.slice(1),[ws,seat,"user","message",1]);
      const row=options.missing?null:rows.find(r=>r.id===params[0]&&r.workspaceId===ws&&r.agentId===seat&&r.role==="user"&&r.kind==="message");
      return {rows:row?[[row.role,row.content,row.kind]]:[]};
    }
    if(sql.startsWith('insert into "messages"')){
      if(options.failInsert)throw Error("synthetic late persistence failure");
      const [workspaceId,agentId,role,content,kind,metadata]=params;
      replies.push({workspaceId,agentId,role,content,kind,metadata:JSON.parse(String(metadata))});return {rows:[["88000000-0000-4000-8000-000000000031"]]};
    }
    if(sql.startsWith('update "jobs"')){
      if(!owns(params.slice(-6)))return {rows:[]};
      const field=(name:string)=>params[Number(sql.match(new RegExp('"'+name+'" = \\$(\\d+)'))?.[1])-1];
      const status=String(field("status"));
      if(options.failSuccessWrite && status==="SUCCEEDED") throw Error("synthetic failure updating the terminal claim");
      if(options.failUncertainWrite && status==="FAILED") throw Error("synthetic failure recording uncertainty");
      job.status=status;job.lastError=field("last_error") as string|null;
      return {rows:[[job.id]]};
    }
    throw Error("Unexpected synthetic inbox worker SQL");
  });
  const database = Object.assign(Object.create(proxy), {
    async transaction<T>(fn: (tx: typeof proxy) => Promise<T>) {
      const saved = structuredClone(job), length = replies.length;
      let result: T;
      try { result = await fn(proxy); }
      catch (err) { Object.assign(job, saved); replies.length = length; throw err; }
      if (options.lostSuccessAck) throw Error("synthetic lost commit acknowledgement");
      return result;
    },
  });
  const history:Turn[][]=[];
  const run=(provided:unknown=refs,subject:string|null=seat,answer?:()=>Promise<Reply>)=>runBoundInboxJob(
    database as Parameters<typeof runBoundInboxJob>[0],claim,subject,provided,async(agent,turns)=>{
      dispatches++;assert.equal(agent.id,seat);assert.equal(agent.workspaceId,ws);history.push(turns);
      return answer?answer():reply;
    });
  return {job,replies,history,run,dispatches:()=>dispatches,seatReads:()=>seatReads};
}

test("bound worker replies to the exact admitted ask, with no later or foreign turn and deterministic tie cutoff",async()=>{
  const f=fixture();
  assert.equal(await f.run(),"completed");assert.equal(f.dispatches(),1);
  assert.deepEqual(f.history[0].map(t=>t.content),["older microsecond","same-time prior","exact admitted ask"]);
  assert.equal(f.history[0].at(-1)?.role,"user");
  assert.deepEqual(f.replies,[{workspaceId:ws,agentId:seat,role:"assistant",content:"Synthetic answer",kind:"message",metadata:{provider:"fixture",replyToInboxMessageId:target}}]);
  assert.equal(f.job.status,"SUCCEEDED");assert.equal(f.job.lastError,null);
  assert.equal(await f.run(),"not-owned");assert.equal(f.dispatches(),1);
});

test("legacy, mismatched, foreign, missing and paused references refuse terminally without a model dispatch",async()=>{
  for(const [f,provided,subject,reason] of [
    [fixture(),{agentId:seat},seat,/no exact admitted message/],
    [fixture(),{agentId:otherSeat,messageId:target},seat,/invalid seat or message reference/],
    [fixture(),{agentId:seat,messageId:"88000000-0000-4000-8000-000000000013"},seat,/message is unavailable/],
    [fixture({missing:true}),refs,seat,/message is unavailable/],
    [fixture({paused:true}),refs,seat,/seat is paused/],
  ] as const){
    assert.equal(await f.run(provided,subject),"refused");assert.equal(f.job.status,"FAILED");assert.match(f.job.lastError??"",reason);
    assert.equal(f.dispatches(),0);assert.equal(f.replies.length,0);
  }
});

test("lost ownership refuses before dispatch; uncertain dispatch or persistence never goes through retry",async()=>{
  const lost=fixture({loseBeforeDispatch:true});assert.equal(await lost.run(),"not-owned");assert.equal(lost.dispatches(),0);
  const failure=fixture();assert.equal(await failure.run(refs,seat,async()=>{throw Error("synthetic provider detail");}),"uncertain");
  assert.equal(failure.job.status,"FAILED");assert.match(failure.job.lastError??"",/may have been attempted/);assert.doesNotMatch(failure.job.lastError??"",/synthetic provider detail/);
  assert.equal(await failure.run(),"not-owned");assert.equal(failure.dispatches(),1);
  const late=fixture({failInsert:true});assert.equal(await late.run(),"uncertain");assert.equal(late.job.status,"FAILED");assert.equal(late.replies.length,0);
  const ack=fixture({lostSuccessAck:true});assert.equal(await ack.run(),"uncertain");assert.equal(ack.job.status,"SUCCEEDED");assert.equal(ack.replies.length,1);
  assert.equal(await ack.run(),"not-owned");assert.equal(ack.dispatches(),1);
});

test("late ownership change and failed completion cannot leave an orphaned assistant reply", async () => {
  const changed=fixture();
  assert.equal(await changed.run(refs,seat,async()=>{ changed.job.attempts++;return reply; }),"uncertain");
  assert.equal(changed.replies.length,0);assert.equal(changed.job.status,"RUNNING");
  assert.equal(await changed.run(),"not-owned");assert.equal(changed.dispatches(),1);
  const refused=fixture({failSuccessWrite:true});
  assert.equal(await refused.run(),"uncertain");assert.equal(refused.job.status,"FAILED");assert.equal(refused.replies.length,0);
  assert.equal(await refused.run(),"not-owned");assert.equal(refused.dispatches(),1);
  const unavailable=fixture({failInsert:true,failUncertainWrite:true});
  assert.equal(await unavailable.run(),"uncertain");
  assert.equal(unavailable.job.status,"RUNNING");assert.equal(unavailable.replies.length,0);
  assert.equal(unavailable.dispatches(),1);
});
