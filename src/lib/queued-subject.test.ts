import { test } from "node:test";
import assert from "node:assert/strict";
import { drizzle } from "drizzle-orm/pg-proxy";
import { queuedChannel, queuedDigest, queuedWatch, queuedSubjectReference, queuedDeliveryEvent } from "./queued-delivery-subject.ts";
import { queuedBrief, queuedRoutine } from "./queued-brief-subject.ts";

const id=(n:number)=>"ed000000-0000-4000-8000-"+String(n).padStart(12,"0");
const ws=id(1), subject=id(2), team=id(3), foreign=id(4);
const methods = [queuedChannel,queuedDigest,queuedWatch] as const;
type Database=Parameters<typeof queuedBrief>[0];
function fake(read:(sql:string,p:unknown[])=>unknown[][]) {
  return drizzle(async(sql,p)=>({rows:read(sql,p)})) as unknown as Database;
}
test("queued references agree, permit a single legacy reference, and never guess mismatching subjects",()=>{
  for(const [s,p,expected] of [[subject,null,subject],[null,subject,subject],[subject,subject.toUpperCase(),subject],[subject,foreign,null],
    [null,{},null],["junk",subject,null],[null,null,null]] as const)
    assert.equal(queuedSubjectReference(s,p),expected);
});
test("delivery subjects require the exact enabled record in the workspace, never query a conflicting subject",async()=>{
  let reads=0;const db=fake((sql,p)=>{
    reads++;assert.match(sql,/"workspace_id" = \$2/);assert.match(sql,/"enabled" = \$3/);
    assert.deepEqual(p.slice(2),[true,1]);return p[0]===subject && p[1]===ws?[[subject,ws]]:[];
  });
  for(const lookup of methods) {
    assert.equal((await lookup(db,ws,subject,subject))?.id,subject);
    assert.equal(await lookup(db,foreign,subject,subject),null);
    const prev=reads;assert.equal(await lookup(db,ws,subject,foreign),null);assert.equal(prev,reads);
  }
});
test("retry event identifiers are scoped before projection; unrecognised shapes do not dispatch",async()=>{
  const db=fake((sql,p)=>{assert.match(sql,/"workspace_id" = \$2/);return p[0]===subject&&p[1]===ws?[[subject]]:[];});
  const event={kind:"run",title:"fixture",status:"COMPLETED",summary:"fixed",runId:subject};
  assert.deepEqual(await queuedDeliveryEvent(db,ws,event),event);
  for(const patch of [{runId:foreign},{approvalId:foreign},{summary:{}},{kind:"other"}])
    assert.equal(await queuedDeliveryEvent(db,ws,{...event,...patch}),null);
});
test("a queued routine requires its own workspace, active seat, and an enabled schedule unless explicitly manual",async()=>{
  for (const manual of [false,true]){
    let called=false;
    const db=fake((sql,p)=>{called=true;assert.match(sql,/inner join "agents"/);assert.match(sql,/"agents"."workspace_id" = /);
      assert.match(sql,/"routines"."workspace_id" = /);assert.match(sql,/"agents"."deleted_at" is null/);
      assert.equal(sql.includes('"routines"."enabled" = '),!manual);
      assert.deepEqual(p,manual?[ws,"ACTIVE",subject,ws,1]:[ws,"ACTIVE",subject,ws,true,1]);return [];});
    assert.equal(await queuedRoutine(db,ws,subject,subject,manual),null);assert.ok(called);
  }
});
test("brief admission uses the authentic producer's subject: trigger/channel id, or Slack team id plus connection",async()=>{
  const reads:string[]=[];
  const db=fake((sql,p)=>{
    const table=sql.match(/from "(\w+)"/)?.[1]??"";reads.push(table);
    if (table==="teams") return p[0]===team && p[1]===ws?[[team,ws]]:[];
    assert.match(sql,/"workspace_id" = /);assert.match(sql,/"team_id" = /);assert.match(sql,/"enabled" = /);
    return p[0]===subject && p[1]===ws && p[2]===team && p.includes(true)?[[subject]]:[];
  });
  const common={workspaceId:ws,subjectId:subject};
  for(const createdBy of ["trigger","email","telegram","slack"]) {
    const job={...common,createdBy,subjectId:createdBy==="slack"?team:subject,payload:{teamId:team,text:"fixture",
      ...(createdBy==="trigger"?{triggerId:subject}:createdBy==="slack"?{slack:{connectionId:subject,channel:"C0",threadTs:null}}:{})}};
    assert.equal((await queuedBrief(db,job))?.team.id,team);
    assert.equal(await queuedBrief(db,{...job,workspaceId:foreign}),null);
    assert.equal(await queuedBrief(db,{...job,subjectId:foreign}),null);
  }
  const n=reads.length;
  assert.equal(await queuedBrief(db,{...common,createdBy:"email",payload:{teamId:team,text:"x",slack:{}}}),null);
  assert.equal(await queuedBrief(db,{...common,createdBy:"other",payload:{teamId:team,text:"x"}}),null);
  assert.equal(reads.length,n);
});
