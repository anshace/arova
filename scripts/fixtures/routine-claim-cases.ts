/** Called only from disposable schema fixtures. No live model, tool, delivery or credentials. */
import assert from "node:assert/strict";
import {eq} from "drizzle-orm";
import type {NodePgDatabase} from "drizzle-orm/node-postgres";
import {routines} from "../../src/db/schema.ts";
import {admitRoutineDispatch,cancelRecordedRun,settleRoutineRun,startRoutineRun,RoutineAdmissionRefused,RoutineQueueOwnershipUnconfirmed} from "../../src/lib/routine-run-ownership.ts";
type Query=(q:string,p?:unknown[])=>Promise<{rows:Record<string,unknown>[]}>;
export async function exerciseRoutineClaims(db:NodePgDatabase,query:Query) {
  const id=(n:number)=>"f6000000-0000-4000-8000-"+String(n).padStart(12,"0");
  const ws=id(1),other=id(2),seat=id(3),rt=id(4),job=id(5);
  await query("INSERT INTO workspaces(id,name) VALUES ($1,'Synthetic routine claim'),($2,'Second fixture')",[ws,other]);
  await query("INSERT INTO agents(id,workspace_id,name,role,provider) VALUES ($1,$2,'Synthetic seat','fixture','local')",[seat,ws]);
  await query("INSERT INTO routines(id,workspace_id,agent_id,name,description,schedule) VALUES ($1,$2,$3,'Synthetic routine','fixture','Every hour')",[rt,ws,seat]);
  const [routine]=await db.select().from(routines).where(eq(routines.id,rt));
  const start=async(n:number,queued=false)=>startRoutineRun(db,ws,routine,{id:id(n),workspaceId:ws,agentId:seat,routineId:rt,title:"Synthetic run",status:"RUNNING"},queued?{workspaceId:ws,jobId:job,workerId:"routine-fixture",kind:"manual_run",attempt:1}:undefined);
  const identity=(n:number)=>({workspaceId:ws,routineId:rt,runId:id(n)});
  const reply={content:"synthetic projected answer",metadata:{fixture:true}};
  const finish=(n:number)=>settleRoutineRun(db,identity(n),routine,{status:"COMPLETED",summary:"synthetic complete",manual:true,nextRun:null,reply});
  const count=async(q:string,p:unknown[]=[])=>Number((await query(q,p)).rows[0]?.n);
  await start(10);assert.equal(await admitRoutineDispatch(db,identity(10),"synthetic","catalog"),true);await assert.rejects(start(11),RoutineAdmissionRefused);assert.equal(await count("SELECT count(*) AS n FROM runs WHERE id=$1",[id(11)]),0);
  await assert.rejects(cancelRecordedRun(db,other,id(10)));
  await cancelRecordedRun(db,ws,id(10));assert.equal(await admitRoutineDispatch(db,identity(10),"synthetic"),false);
  assert.equal((await finish(10)).status,"CANCELLED");
  await query("INSERT INTO jobs(id,workspace_id,kind,status,worker_id,attempts,lease_until) VALUES ($1,$2,'manual_run','RUNNING','routine-fixture',1,now()+interval '1 hour')",[job,ws]);
  await start(12,true);
  assert.equal(await count("SELECT count(*) AS n FROM run_queue_attempts WHERE job_id=$1 AND run_id=$2",[job,id(12)]),1);
  // Independent fixture conditions; the immutable original link is never modified.
  for(const [set,undo] of [
    ["lease_until=now()-interval '1 hour'","lease_until=now()+interval '1 hour'"],
    ["worker_id='other-worker'","worker_id='routine-fixture'"],["attempts=2","attempts=1"],["status='CANCELLED'","status='RUNNING'"]
  ]){
    await query("UPDATE jobs SET "+set+" WHERE id=$1",[job]);
    for(const phase of ["catalog","completion"] as const)await assert.rejects(admitRoutineDispatch(db,identity(12),"synthetic",phase),RoutineQueueOwnershipUnconfirmed);
    await query("UPDATE jobs SET "+undo+" WHERE id=$1",[job]);
  }
  assert.equal(await count("SELECT count(*) AS n FROM run_steps WHERE run_id=$1 AND title LIKE '%admitted'",[id(12)]),0);
  assert.equal(await admitRoutineDispatch(db,identity(12),"synthetic"),true);
  // An intercepted provider result arrives after the explicit stop. Observed usage can be recorded,
  // but it may not post an answer, emit a success, release a newer run or replay the request.
  let release!:()=>void;const response=new Promise<void>(r=>{release=r;});
  const pending=response.then(async()=>{await query("UPDATE runs SET input_tokens=5,output_tokens=7 WHERE id=$1",[id(12)]);return finish(12);});
  await cancelRecordedRun(db,ws,id(12));await start(13);release();
  const late=await pending;assert.equal(late.stored,false);assert.equal(late.status,"CANCELLED");
  assert.equal(await count("SELECT count(*) AS n FROM routine_run_claims WHERE routine_id=$1 AND run_id=$2",[rt,id(13)]),1);
  assert.equal(await count("SELECT count(*) AS n FROM runs WHERE id=$1 AND input_tokens=5 AND output_tokens=7",[id(12)]),1);
  assert.equal(await count("SELECT count(*) AS n FROM messages WHERE workspace_id=$1",[ws]),0);
  // A late DB refusal must roll back every terminal write including claim release.
  await query("ALTER TABLE messages ADD CONSTRAINT routine_fixture_refusal CHECK (content <> 'synthetic projected answer')");
  await assert.rejects(finish(13));
  assert.equal(await count("SELECT count(*) AS n FROM routine_run_claims WHERE routine_id=$1 AND run_id=$2",[rt,id(13)]),1);
  assert.equal(await count("SELECT count(*) AS n FROM runs WHERE id=$1 AND status='RUNNING'",[id(13)]),1);
  await query("ALTER TABLE messages DROP CONSTRAINT routine_fixture_refusal");
  assert.equal((await finish(13)).stored,true);assert.equal((await finish(13)).stored,false);
  assert.equal(await count("SELECT count(*) AS n FROM messages WHERE workspace_id=$1",[ws]),1);
  assert.equal(await count("SELECT count(*) AS n FROM events WHERE workspace_id=$1 AND type='routine.ran'",[ws]),1);
  assert.equal(await count("SELECT count(*) AS n FROM routine_run_claims WHERE routine_id=$1",[rt]),0);
  // Competing terminals on separate native PostgreSQL connections must leave one durable
  // verdict, one release, and an answer only if completion won the run-row lock.
  await start(16);
  const [stopped,finished]=await Promise.allSettled([cancelRecordedRun(db,ws,id(16)),finish(16)]);
  assert.equal(finished.status,"fulfilled");
  const verdict=(await query("SELECT status FROM runs WHERE id=$1",[id(16)])).rows[0]?.status;
  assert.ok(verdict==="CANCELLED" || verdict==="COMPLETED");
  assert.equal(stopped.status,verdict==="CANCELLED"?"fulfilled":"rejected");
  assert.equal(await count("SELECT count(*) AS n FROM routine_run_claims WHERE routine_id=$1",[rt]),0);
  assert.equal(await count("SELECT count(*) AS n FROM messages WHERE workspace_id=$1",[ws]),verdict==="COMPLETED"?2:1);
  // A legacy marker is not transferable ownership. Explicitly stopping an unlinked legacy run
  // must not release a possibly unrelated marker or infer how much external work happened.
  await query("UPDATE routines SET last_status='RUNNING' WHERE id=$1",[rt]);
  await query("INSERT INTO runs(id,workspace_id,agent_id,routine_id,title,status) VALUES ($1,$2,$3,$4,'Legacy fixture','RUNNING')",[id(14),ws,seat,rt]);
  await cancelRecordedRun(db,ws,id(14));await assert.rejects(start(15),RoutineAdmissionRefused);
  assert.equal(await count("SELECT count(*) AS n FROM routines WHERE id=$1 AND last_status='RUNNING'",[rt]),1);
  const rt2=id(17);
  await query("INSERT INTO routines(id,workspace_id,agent_id,name,description,schedule) VALUES ($1,$2,$3,'Synthetic active routine','fixture','Every hour')",[rt2,ws,seat]);
  const [second]=await db.select().from(routines).where(eq(routines.id,rt2));
  await startRoutineRun(db,ws,second,{id:id(18),workspaceId:ws,agentId:seat,routineId:rt2,title:"Active cascade fixture",status:"RUNNING"});
  await query("DELETE FROM workspaces WHERE id=$1",[ws]);
  assert.equal(await count("SELECT count(*) AS n FROM routine_run_claims WHERE workspace_id=$1",[ws]),0);
}
