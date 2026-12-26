import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
const rid=process.env.GITHUB_RUN_ID??"", attempt=process.env.GITHUB_RUN_ATTEMPT??"";
if (process.env.GITHUB_ACTIONS!=="true" || process.env.RUNNER_ENVIRONMENT!=="github-hosted" || process.env.RUNNER_OS!=="Linux" ||
    !/^\d+$/.test(rid)||!/^\d+$/.test(attempt)||process.env.AROVA_SMOKE_PROJECT!=="arova-smoke-"+rid+"-"+attempt+"-restore"||
    process.env.SCHEDULER_WORKER!=="off"||process.env.DATABASE_URL!=="postgresql://arova:arova_smoke_fixture@db:5432/arova_queue_attempt_fixture")
  throw Error("Only run in the hosted disposable ownership fixture.");
const {pool,db}=await import("../../src/db/index.ts");
const {exerciseRunAttempts}=await import("./queue-run-ownership-cases.ts");
const {withRunAttempt}=await import("../../src/lib/queue-run-ownership.ts");
const {runs}=await import("../../src/db/schema.ts");
try {
  const [safe]=(await pool.query("SELECT current_database()='arova_queue_attempt_fixture' AND (SELECT count(*) FROM jobs)=0 AND (SELECT count(*) FROM run_queue_attempts)=0 AND (SELECT count(*) FROM credentials)=0 AS safe")).rows;
  assert.equal(safe.safe,true);
  await exerciseRunAttempts(db,(q,p)=>pool.query(q,p));
  const {exerciseRoutineClaims}=await import("./routine-claim-cases.ts");
  await exerciseRoutineClaims(db,(q,p)=>pool.query(q,p));
  const {actualRoutineStop}=await import("./routine-runner-stop-smoke.ts");
  await actualRoutineStop();
  console.log("PASS exact routine dispatch/stop/late-result ownership, atomic release/rollback, legacy markers retained");
  // Independent native connections: an already updating attempt wins. A waiting old
  // admission must re-evaluate ownership and cannot produce a run, even after reading it.
  const ws="f5000000-0000-4000-8000-000000000001", job="f5000000-0000-4000-8000-000000000002";
  await pool.query("INSERT INTO workspaces(id,name) VALUES ($1,'Synthetic lock fixture')",[ws]);
  await pool.query("INSERT INTO jobs(id,workspace_id,kind,status,worker_id,attempts,lease_until) VALUES ($1,$2,'trigger_brief','RUNNING','first-fixture-worker',1,now()+interval '1 hour')",[job,ws]);
  const blocker=await pool.connect();
  let created=false,waiting=false,execution:Promise<unknown>|undefined;
  try {
    await blocker.query("BEGIN");await blocker.query("UPDATE jobs SET status='CANCELLED' WHERE id=$1",[job]);
    execution=withRunAttempt(db,ws,{jobId:job,workspaceId:ws,kind:"trigger_brief",workerId:"first-fixture-worker",attempt:1},async tx=>{
      created=true;return tx.insert(runs).values({workspaceId:ws,agentId:ws,title:"Unexpected fixture run"}).returning({id:runs.id});
    });
    const observed=execution.then(()=>false,()=>true);
    for(let i=0;i<80;i++){
      waiting=(await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%for update%') AS waiting")).rows[0]?.waiting;
      if(waiting) break;await delay(50);
    }
    await blocker.query("COMMIT");assert.equal(await observed,true);assert.equal(waiting,true);assert.equal(created,false);
  } finally {await blocker.query("ROLLBACK").catch(()=>{});blocker.release();await execution?.catch(()=>{});}
  console.log("PASS immutable queued ownership links, fresh/legacy/uncertain observations, late rollback and scoped concurrent cancellation; no provider calls");
} finally {await pool.end();}
