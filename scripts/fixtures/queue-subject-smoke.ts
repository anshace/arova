/** Only the disposable hosted clone may start this isolated queue consumer. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
const rid = process.env.GITHUB_RUN_ID ?? "", attempt = process.env.GITHUB_RUN_ATTEMPT ?? "";
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    process.env.RUNNER_OS !== "Linux" || !/^\d+$/.test(rid) || !/^\d+$/.test(attempt) ||
    process.env.AROVA_SMOKE_PROJECT !== "arova-smoke-" + rid + "-" + attempt + "-restore" ||
    process.env.SCHEDULER_WORKER !== "off" ||
    process.env.DATABASE_URL !== "postgresql://arova:arova_smoke_fixture@db:5432/arova_queue_subject_fixture") {
  throw new Error("Only run this check in the disposable hosted queue-subject fixture.");
}
const { db, pool } = await import("../../src/db/index.ts");
const { queuedChannel, queuedWatch, queuedDigest } = await import("../../src/lib/queued-delivery-subject.ts");
const { queuedRoutine, queuedBrief } = await import("../../src/lib/queued-brief-subject.ts");
const id=(n:number)=>"f3000000-0000-4000-8000-"+String(n).padStart(12,"0");
const owner=id(1), other=id(2), team=id(3), seat=id(4), routine=id(5), channel=id(6), digest=id(7), watch=id(8), trigger=id(9);
let worker:ReturnType<typeof spawn>|undefined, closed:Promise<number|null>|undefined;
try {
  const [guard]=(await pool.query("SELECT current_database()='arova_queue_subject_fixture' AND (SELECT count(*) FROM jobs)=0 AND (SELECT count(*) FROM worker_heartbeats)=0 AND (SELECT count(*) FROM credentials)=0 AND (SELECT count(*) FROM channels)=0 AS safe")).rows;
  assert.equal(guard.safe,true);
  await pool.query("INSERT INTO workspaces(id,name,timezone) VALUES ($1,'Synthetic owner','UTC'),($2,'Synthetic second workspace','UTC')",[owner,other]);
  await pool.query("INSERT INTO teams(id,workspace_id,name) VALUES ($1,$2,'Synthetic team')",[team,owner]);
  await pool.query("INSERT INTO agents(id,workspace_id,team_id,name,role,provider) VALUES ($1,$2,$3,'Synthetic seat','fixture','local')",[seat,owner,team]);
  await pool.query("INSERT INTO routines(id,workspace_id,agent_id,name,description,schedule,timezone) VALUES ($1,$2,$3,'Synthetic routine','fixture','Every hour','UTC')",[routine,owner,seat]);
  await pool.query("INSERT INTO channels(id,workspace_id,team_id,kind,name,target,token) VALUES ($1,$2,$3,'telegram','Synthetic channel','-123','synthetic-queue-subject-only')",[channel,owner,team]);
  await pool.query("INSERT INTO digests(id,workspace_id,channel_id) VALUES ($1,$2,$3)",[digest,owner,channel]);
  await pool.query("INSERT INTO watches(id,workspace_id,title,url) VALUES ($1,$2,'Synthetic watch','http://127.0.0.1/fixture')",[watch,owner]);
  await pool.query("INSERT INTO triggers(id,workspace_id,team_id,token) VALUES ($1,$2,$3,'synthetic-queue-subject-only')",[trigger,owner,team]);
  const brief={workspaceId:owner,createdBy:"trigger",subjectId:trigger,payload:{teamId:team,triggerId:trigger,text:"fixture"}};
  assert.equal((await queuedBrief(db,brief))?.team.id,team);
  assert.equal((await queuedRoutine(db,owner,routine,routine,false))?.id,routine);
  assert.equal((await queuedChannel(db,owner,channel,channel))?.id,channel);
  assert.equal((await queuedWatch(db,owner,watch,watch))?.id,watch);
  assert.equal((await queuedDigest(db,owner,digest,digest))?.id,digest);
  await pool.query("UPDATE routines SET enabled=false WHERE id=$1",[routine]);
  assert.equal(await queuedRoutine(db,owner,routine,routine,false),null);
  assert.equal((await queuedRoutine(db,owner,routine,routine,true))?.id,routine);
  const event={kind:"test",title:"Fixture",status:"READY",summary:"Synthetic"};
  const cases=[
    [other,"routine",routine,{routineId:routine},"tick"],[other,"manual_run",routine,{routineId:routine},"person"],
    [owner,"routine",routine,{routineId:routine},"tick"],[other,"trigger_brief",trigger,brief.payload,"trigger"],
    [owner,"trigger_brief",channel,{teamId:team,text:"fixture"},"email"],
    [other,"channel_retry",channel,{channelId:channel,event},"delivery"],[owner,"channel_retry",channel,{channelId:id(50),event},"delivery"],
    [other,"watch_check",watch,{watchId:watch},"tick"],[owner,"watch_check",watch,{watchId:"invalid"},"tick"],
    [other,"digest",digest,{digestId:digest},"tick"],[owner,"digest",digest,{digestId:id(50)},"tick"],
  ] as const;
  for(const [index,[ws,kind,subject,payload,createdBy]] of cases.entries())
    await pool.query("INSERT INTO jobs(id,workspace_id,kind,subject_id,payload,created_by) VALUES ($1,$2,$3,$4,$5,$6)",[id(100+index),ws,kind,subject,payload,createdBy]);
  const skipDigest=id(51), skipJob=id(52), busyJob=id(53);
  await pool.query("UPDATE routines SET last_status='RUNNING' WHERE id=$1",[routine]);
  await pool.query("INSERT INTO jobs(id,workspace_id,kind,subject_id,payload,created_by) VALUES ($1,$2,'manual_run',$3,$4,'person')",
    [busyJob,owner,routine,{routineId:routine,key:"synthetic-busy"}]);
  await pool.query("INSERT INTO digests(id,workspace_id) VALUES ($1,$2)",[skipDigest,owner]);
  await pool.query("INSERT INTO jobs(id,workspace_id,kind,subject_id,payload,created_by) VALUES ($1,$2,'digest',$3,$4,'tick')",
    [skipJob,owner,skipDigest,{digestId:skipDigest}]);
  // Stop any HTTP transport before it can leave this process; a regression that attempts
  // a network request still fails the fixture, independently of job status.
  const denyFetch="data:text/javascript,"+encodeURIComponent('globalThis.fetch=async()=>{console.error("UNEXPECTED_FIXTURE_FETCH");throw Error("Fixture network disabled")}');
  worker=spawn(process.execPath,["--import",denyFetch,"--import","./scripts/worker-hooks.mjs","src/worker/index.ts"],{
    env:{...process.env,WORKER_POLL_MS:"500",WORKER_CONCURRENCY:"1"},stdio:["ignore","pipe","pipe"]});
  let logs="";
  worker.stdout!.on("data",chunk=>{logs=(logs+chunk).slice(-20000);});
  worker.stderr!.on("data",chunk=>{logs=(logs+chunk).slice(-20000);});
  closed=new Promise((resolve,reject)=>{worker!.once("error",reject);worker!.once("close",resolve);});
  let all=false;
  for(let n=0;n<240;n++){
    const [r]=(await pool.query("SELECT count(*)::int AS n FROM jobs WHERE status='FAILED' AND attempts=1 AND last_error LIKE 'The queued subject or its references are unavailable%'")).rows;
    if(r.n===cases.length){
      const [skip]=(await pool.query("SELECT status FROM jobs WHERE id=$1",[skipJob])).rows;
      const [busy]=(await pool.query("SELECT status,attempts,last_error FROM jobs WHERE id=$1",[busyJob])).rows;
      if(skip?.status==="SUCCEEDED" && busy?.status==="FAILED" && busy.attempts===1 && busy.last_error?.startsWith("No new routine run was admitted")){all=true;break;}
    }
    if(worker.exitCode!==null) break;
    await delay(100);
  }
  assert.equal(all,true,"every refused subject must be terminal on its first claim");
  worker.kill("SIGTERM");assert.equal(await closed,0);assert.doesNotMatch(logs,/UNEXPECTED_FIXTURE_FETCH/);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM events WHERE workspace_id=$1 AND type='digest.skipped'",[owner])).rows[0]?.n,1);
  const [evidence]=(await pool.query("SELECT (SELECT count(*) FROM runs)=0 AND (SELECT count(*) FROM model_usage)=0 AND (SELECT count(*) FROM channel_deliveries)=0 AND (SELECT count(*) FROM attention_items)=0 AND (SELECT last_checked_at IS NULL FROM watches WHERE id=$1) AND (SELECT last_sent_at IS NULL FROM digests WHERE id=$2) AS safe",[watch,digest])).rows;
  assert.equal(evidence.safe,true,"no provider, run, delivery, digest or watch activity");
  console.log("PASS scoped queue subjects: valid references resolve; 11 disabled, foreign, malformed or conflicting jobs refuse before work, with no provider attempts");
} finally {
  if(worker && worker.exitCode===null) worker.kill("SIGTERM");
  if(closed) await closed.catch(()=>{});
  await pool.end();
}
