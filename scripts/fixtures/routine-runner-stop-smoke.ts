/** Invoked only inside the guarded queue ownership clone. Intercept, never send, model traffic. */
import assert from "node:assert/strict";
import {eq} from "drizzle-orm";
import {db,pool} from "../../src/db/index.ts";
import {routines} from "../../src/db/schema.ts";
import {admitRoutineDispatch,cancelRecordedRun,RoutineQueueOwnershipUnconfirmed} from "../../src/lib/routine-run-ownership.ts";
import {executeRoutine} from "../../src/lib/routine-runner.ts";
export async function actualRoutineStop() {
  const ws="fa000000-0000-4000-8000-000000000001", seat="fa000000-0000-4000-8000-000000000002", rt="fa000000-0000-4000-8000-000000000003";
  if(process.env.DATABASE_URL!=="postgresql://arova:arova_smoke_fixture@db:5432/arova_queue_attempt_fixture" ||
     process.env.GITHUB_ACTIONS!=="true" || process.env.SCHEDULER_WORKER!=="off")throw Error("Disposable fixture required.");
  await pool.query("INSERT INTO workspaces(id,name) VALUES ($1,'Synthetic intercepted routine')",[ws]);
  await pool.query("INSERT INTO agents(id,workspace_id,name,role,provider) VALUES ($1,$2,'Synthetic','fixture','routine_probe')",[seat,ws]);
  await pool.query("INSERT INTO routines(id,workspace_id,agent_id,name,description,schedule) VALUES ($1,$2,$3,'Synthetic','fixture','Every hour')",[rt,ws,seat]);
  const [routine]=await db.select().from(routines).where(eq(routines.id,rt));
  const original=globalThis.fetch;
  // This dedicated fixture process exits immediately after checks; never read any live credential.
  Object.assign(process.env,{PROVIDERS:"routine_probe",ROUTINE_PROBE_API_KEY:"synthetic-only",ROUTINE_PROBE_MODEL:"fixture",ROUTINE_PROBE_BASE_URL:"https://routine-fixture.invalid/v1"});
  let posts=0;
  try{
    globalThis.fetch=async(url,init)=>{
      const parsed=new URL(typeof url==="string"?url:url instanceof URL?url.href:url.url);
      assert.equal(parsed.hostname,"routine-fixture.invalid");
      if(init?.method!=="POST")return Response.json({data:[{id:"fixture"}]});
      posts++;
      const [active]=(await pool.query("SELECT run_id FROM routine_run_claims WHERE workspace_id=$1 AND routine_id=$2",[ws,rt])).rows;
      assert.ok(active?.run_id);
      // A different transaction commits the stop before the in-flight response is released.
      await cancelRecordedRun(db,ws,active.run_id);
      return Response.json({choices:[{message:{content:"synthetic answer withheld after stop"}}],usage:{prompt_tokens:5,completion_tokens:7}});
    };
    const out=await executeRoutine(ws,routine,new Date(),null,{idempotencyKey:"fixture-stop-in-flight"});
    assert.equal(posts,1);assert.equal(out.status,"CANCELLED");assert.equal(out.retryAllowed,false);
    const [actual]=(await pool.query("SELECT (SELECT count(*) FROM messages WHERE workspace_id=$1)=0 AND (SELECT count(*) FROM routine_run_claims WHERE workspace_id=$1)=0 AND (SELECT count(*) FROM model_usage WHERE workspace_id=$1 AND calls=1 AND input_tokens=5 AND output_tokens=7)=1 AND (SELECT count(*) FROM runs WHERE workspace_id=$1 AND status='CANCELLED' AND input_tokens=5 AND output_tokens=7)=1 AND (SELECT last_status='CANCELLED' FROM routines WHERE id=$2) AS good",[ws,rt])).rows;
    assert.equal(actual.good,true,"in-flight observed usage survives, stopped answer does not publish or re-dispatch");
    // Separate provider name avoids the catalog cache. Expire the original job after its
    // catalog read but before completion; the runner may not issue a POST or project failure.
    const job="fa000000-0000-4000-8000-000000000004";
    await pool.query("INSERT INTO jobs(id,workspace_id,kind,status,worker_id,attempts,lease_until) VALUES ($1,$2,'manual_run','RUNNING','fixture-owner',1,now()+interval '1 hour')",[job,ws]);
    await pool.query("UPDATE agents SET provider='routine_lease_probe' WHERE id=$1",[seat]);
    Object.assign(process.env,{PROVIDERS:"routine_lease_probe",ROUTINE_LEASE_PROBE_API_KEY:"synthetic-only",ROUTINE_LEASE_PROBE_MODEL:"fixture",ROUTINE_LEASE_PROBE_BASE_URL:"https://lease-fixture.invalid/v1"});
    let gets=0,forbiddenPosts=0;
    globalThis.fetch=async(url,init)=>{
      assert.equal(new URL(typeof url==="string"?url:url instanceof URL?url.href:url.url).hostname,"lease-fixture.invalid");
      if(init?.method==="POST"){forbiddenPosts++;throw Error("No dispatch after lost ownership");}
      gets++;await pool.query("UPDATE jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[job]);
      return Response.json({data:[{id:"fixture"}]});
    };
    const lost=await executeRoutine(ws,routine,new Date(),null,{idempotencyKey:"fixture-lease-loss"},false,{workspaceId:ws,jobId:job,attempt:1,workerId:"fixture-owner",kind:"manual_run"});
    assert.equal(gets,1);assert.equal(forbiddenPosts,0);assert.equal(lost.ownershipUnconfirmed,true);assert.equal(lost.retryAllowed,false);
    const id={runId:lost.runId,routineId:rt,workspaceId:ws};
    const [kept]=(await pool.query("SELECT (SELECT status='RUNNING' FROM runs WHERE id=$1) AND (SELECT run_id=$1 FROM routine_run_claims WHERE routine_id=$2) AND NOT EXISTS(SELECT 1 FROM run_steps WHERE run_id=$1 AND title='Model request admitted') AS safe",[lost.runId,rt])).rows;
    assert.equal(kept.safe,true);
    // Native independent locks: the job is current at admission start, but waiting on the
    // run lock outlasts its lease. Rechecking the wall clock after that wait must refuse.
    const blocker=await pool.connect();let pending:Promise<void>|undefined;
    try{
      await blocker.query("BEGIN");await blocker.query("SELECT id FROM runs WHERE id=$1 FOR UPDATE",[lost.runId]);
      await pool.query("UPDATE jobs SET lease_until=clock_timestamp()+interval '2 seconds' WHERE id=$1",[job]);
      pending=assert.rejects(admitRoutineDispatch(db,id,"synthetic"),RoutineQueueOwnershipUnconfirmed);
      let waited=false;
      for(let i=0;i<80;i++){waited=(await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%runs%for update%') AS ok")).rows[0]?.ok;if(waited)break;await new Promise(r=>setTimeout(r,50));}
      await pool.query("SELECT pg_sleep(greatest(extract(epoch FROM lease_until-clock_timestamp()),0)::double precision+0.05) FROM jobs WHERE id=$1",[job]);
      await blocker.query("COMMIT");await pending;assert.equal(waited,true);
    }finally{await blocker.query("ROLLBACK").catch(()=>{});blocker.release();await pending?.catch(()=>{});}
    await cancelRecordedRun(db,ws,lost.runId);
  }finally{globalThis.fetch=original;}
}
