/** Synthetic fixture only; callers must attest a disposable database before invocation. */
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { runQueueAttempts, runs } from "../../src/db/schema.ts";
import { observedRunOwner, withRunAttempt, type RunQueueClaim } from "../../src/lib/queue-run-ownership.ts";
type Query = (text:string,p?:unknown[])=>Promise<{rows:Record<string,unknown>[]}>;
export async function exerciseRunAttempts(db:NodePgDatabase, query:Query) {
  const id=(n:number)=>"f4000000-0000-4000-8000-"+String(n).padStart(12,"0");
  const ws=id(1), foreign=id(2), agent=id(3), jobId=id(4);
  const claim:RunQueueClaim={jobId,workspaceId:ws,workerId:"queue-fixture",attempt:1,kind:"eval_suite"};
  await query("INSERT INTO workspaces(id,name,timezone) VALUES ($1,'Synthetic attempt fixture','UTC'),($2,'Other synthetic workspace','UTC')",[ws,foreign]);
  await query("INSERT INTO agents(id,workspace_id,name,role,provider) VALUES ($1,$2,'Synthetic seat','fixture','local')",[agent,ws]);
  await query("INSERT INTO jobs(id,workspace_id,kind,status,worker_id,attempts,lease_until) VALUES ($1,$2,'eval_suite','RUNNING',$3,1,now()+interval '1 hour')",[jobId,ws,claim.workerId]);
  const start=(n:number,c:RunQueueClaim|undefined,opts:{duplicate?:boolean;afterInsert?:()=>void}={})=>withRunAttempt(db,ws,c,async tx=>{
    const created=await tx.insert(runs).values({id:id(n),workspaceId:ws,agentId:agent,title:"Synthetic attempt",status:"RUNNING",idempotencyKey:"fixture:"+n})
      .onConflictDoNothing({target:[runs.workspaceId,runs.idempotencyKey]}).returning({id:runs.id});
    opts.afterInsert?.();return created;
  });
  const inspect=async(n:number)=>(await db.select({value:observedRunOwner()}).from(runs).where(and(eq(runs.id,id(n)),eq(runs.workspaceId,ws))))[0]?.value;
  await start(10,undefined);assert.equal(await inspect(10),"unlinked");
  await start(11,claim);await start(12,claim);assert.equal(await inspect(11),"lease-recorded");
  assert.equal((await start(11,claim)).length,0,"duplicate must never acquire another link");
  const rowCount=async(n:number)=>Number((await query("SELECT count(*)::int AS n FROM runs WHERE id=$1",[id(n)])).rows[0]?.n);
  for(const [i,patch] of [{workspaceId:foreign},{jobId:id(99)},{workerId:"other"},{attempt:2},{kind:"trigger_brief" as const}].entries()){
    await assert.rejects(start(20+i,{...claim,...patch}));assert.equal(await rowCount(20+i),0);
  }
  // Explicit rollback after creation, and a late database constraint on link insertion.
  await assert.rejects(start(30,claim,{afterInsert:()=>{throw Error("synthetic insertion failure");}}));
  assert.equal(await rowCount(30),0);
  await query(`ALTER TABLE run_queue_attempts ADD CONSTRAINT attempt_fixture_refusal CHECK (run_id <> '${id(31)}')`);
  await assert.rejects(start(31,claim));assert.equal(await rowCount(31),0);
  await query("ALTER TABLE run_queue_attempts DROP CONSTRAINT attempt_fixture_refusal");
  await query("UPDATE jobs SET lease_until=now()-interval '1 minute' WHERE id=$1",[jobId]);
  assert.equal(await inspect(11),"unconfirmed");await assert.rejects(start(32,claim));assert.equal(await rowCount(32),0);
  await query("UPDATE jobs SET attempts=2,worker_id='second-fixture-worker',lease_until=now()+interval '1 hour' WHERE id=$1",[jobId]);
  const next={...claim,workerId:"second-fixture-worker",attempt:2};
  assert.equal(await inspect(11),"unconfirmed");assert.equal((await start(11,next)).length,0);
  await start(13,next);assert.equal(await inspect(13),"lease-recorded");
  await assert.rejects(query("UPDATE run_queue_attempts SET worker_id='replacement' WHERE run_id=$1",[id(11)]));
  await assert.rejects(query("DELETE FROM run_queue_attempts WHERE run_id=$1",[id(11)]));
  await assert.rejects(query("DELETE FROM jobs WHERE id=$1",[jobId]));
  await assert.rejects(query("INSERT INTO run_queue_attempts(workspace_id,run_id,job_id,attempt,worker_id) VALUES ($1,$2,$3,1,'fixture')",[foreign,id(10),jobId]));
  const links=await db.select({run:runQueueAttempts.runId,attempt:runQueueAttempts.attempt}).from(runQueueAttempts).where(eq(runQueueAttempts.workspaceId,ws));
  assert.deepEqual(links.sort((a,b)=>a.run.localeCompare(b.run)),[{run:id(11),attempt:1},{run:id(12),attempt:1},{run:id(13),attempt:2}]);
  await query("UPDATE jobs SET status='SUCCEEDED' WHERE id=$1",[jobId]);assert.equal(await inspect(13),"unconfirmed");
  await assert.rejects(start(33,next));assert.equal(await rowCount(33),0);
  await query("DELETE FROM workspaces WHERE id=$1",[ws]);
  assert.equal(Number((await query("SELECT count(*)::int AS n FROM run_queue_attempts WHERE workspace_id=$1",[ws])).rows[0]?.n),0);
  assert.equal(Number((await query("SELECT count(*)::int AS n FROM workspaces WHERE id=$1",[foreign])).rows[0]?.n),1);
}
