/** Fixture-only queue consumer: never permit a real provider call or run outside the disposable database. */
import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';
import type { Pool } from 'pg';
import { realpath, stat } from 'node:fs/promises';

/** Hosted smoke, or an explicitly named fresh loopback cluster owned by this OS user. Never the app database. */
export async function assertBenchmarkFixture() {
  const root=process.env.AROVA_BENCHMARK_TEMP_ROOT;
  if(root) {
    assert.match(root,/^\/tmp\/arova-benchmark-[a-zA-Z0-9]{6}$/);
    assert.equal(await realpath(root),root);
    const info=await stat(root); assert.equal(info.uid,process.getuid?.()); assert.equal(info.mode & 0o777,0o700);
    assert.equal(process.env.SCHEDULER_WORKER,'off');
    assert.match(process.env.DATABASE_URL ?? '', /^postgresql:\/\/arova_benchmark@127\.0\.0\.1:[0-9]{4,5}\/arova_manual_suite_fixture$/);
    const {pool}=await import('../../src/db/index.ts');
    assert.equal((await pool.query("SELECT current_database()='arova_manual_suite_fixture' AND current_user='arova_benchmark' AND current_setting('data_directory')=$1 AS isolated",[root+'/pgdata'])).rows[0].isolated,true);
    return;
  }
  assert.equal(process.env.DATABASE_URL, 'postgresql://arova:arova_smoke_fixture@db:5432/arova_manual_suite_fixture');
  assert.equal(process.env.SCHEDULER_WORKER,'off');
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
  assert.equal(process.env.AROVA_SMOKE_PROJECT,`arova-smoke-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}-restore`);
}

if (!isMainThread && workerData === 'synthetic-queued-benchmark' && parentPort) {
  await assertBenchmarkFixture();
  const port=parentPort;
  port.on('message', command=>{ if(command==='stop') process.emit('SIGTERM','SIGTERM'); });
  port.unref();
  let called=0;
  globalThis.fetch=async(input,init)=>{
    if(String(input)==='https://benchmark.invalid/v1/models') return Response.json({data:[{id:process.env.BENCHFIXTURE_MODEL}]});
    assert.equal(String(input),'https://benchmark.invalid/v1/chat/completions'); assert.equal(init?.method,'POST');
    if(++called===1) {
      const resumed=new Promise<void>(resolve=>{const on=(msg:string)=>{if(msg==='continue'){port.off('message',on);resolve();}};port.on('message',on);});
      port.postMessage('first-request'); await resumed;
    }
    return Response.json({choices:[{message:{role:'assistant',content:'fixture answer'}}],usage:{prompt_tokens:2,completion_tokens:2}});
  };
  await import('../../src/worker/index.ts');
  port.postMessage({calls:called}); port.close();
}

export async function runQueuedBenchmark(pool:Pool, workspace:string, suite:string, job:string, terminal:'SUCCEEDED'|'CANCELLED', firstRequest:()=>Promise<void>) {
  await assertBenchmarkFixture(); assert.equal(isMainThread,true);
  const guard=await pool.query(`SELECT current_database()='arova_manual_suite_fixture' AND NOT EXISTS (SELECT FROM worker_heartbeats) AND NOT EXISTS (SELECT FROM jobs WHERE status IN ('QUEUED','RUNNING','RETRYING')) AS safe`);
  assert.equal(guard.rows[0].safe,true);
  await pool.query("INSERT INTO jobs(id,workspace_id,kind,subject_id,payload,status) VALUES($1,$2,'eval_suite',$3::uuid,jsonb_build_object('suiteId',$3::uuid::text),'QUEUED')", [job,workspace,suite]);
  const worker=new Worker(new URL(import.meta.url),{execArgv:['--import','./scripts/worker-hooks.mjs'],workerData:'synthetic-queued-benchmark',env:{...process.env,WORKER_CONCURRENCY:'1',WORKER_POLL_MS:'500'}});
  let error:unknown, exited=false, seen=false, calls=-1;
  const done=new Promise<void>(resolve=>{worker.on('error',e=>{error=e;});worker.on('exit',code=>{exited=true;if(code&&!error) error=Error('Fixture worker exited '+code);resolve();});});
  worker.on('message',msg=>{ if(msg==='first-request') {seen=true; firstRequest().then(()=>worker.postMessage('continue'),e=>{error=e;});} else if(typeof msg?.calls==='number') calls=msg.calls; });
  const until=Date.now()+150_000; // includes cold loading the real worker on a small CI runner
  try {
    while(true){
      if(error) throw error;
      assert.ok(!exited && Date.now()<until,'queue worker stopped or timed out before expected terminal state');
      if((await pool.query('SELECT status FROM jobs WHERE id=$1',[job])).rows[0].status===terminal) break;
      await delay(30);
    }
    worker.postMessage('stop');
    while(!exited && Date.now()<until) await delay(30);
    assert.ok(exited,'queue worker did not drain'); await done; if(error) throw error;
    assert.ok(seen); return calls;
  } finally { if(!exited) await worker.terminate(); }
}
