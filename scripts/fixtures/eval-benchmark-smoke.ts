/** Guarded disposable database only. Fake fetch never contacts any server. */
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { workspaces } from "../../src/db/schema.ts";

export async function checkBenchmarkWriters() {
  const {assertBenchmarkFixture,runQueuedBenchmark}=await import('./queued-benchmark-worker.ts');
  await assertBenchmarkFixture();
  const {db,pool}=await import("../../src/db/index.ts");
  assert.equal((await pool.query("SELECT current_database()='arova_manual_suite_fixture' AS safe")).rows[0].safe,true);
  const id=(n:number)=>"ed000000-0000-4000-8000-"+String(n).padStart(12,"0");
  const w=id(1),a=id(2),suite=id(3),t1=id(4),t2=id(5);
  await pool.query("INSERT INTO workspaces(id,name) VALUES ($1,'Synthetic benchmarks')",[w]);
  await pool.query("INSERT INTO agents(id,workspace_id,name,role,provider) VALUES($1,$2,'Fixture','Evaluator','benchfixture')",[a,w]);
  for(const [task,prompt] of [[t1,"Synthetic case one"],[t2,"Synthetic case two"]]) {
    await pool.query("INSERT INTO eval_tasks(id,workspace_id,agent_id,name,prompt,expected) VALUES($1,$2,$3,'Synthetic case',$4,'fixture answer')",[task,w,a,prompt]);
  }
  await pool.query("INSERT INTO eval_suites(id,workspace_id,agent_id,name,task_ids,call_ceiling) VALUES($1,$2,$3,'Opaque benchmark fixture',$4::jsonb,2)",[suite,w,a,JSON.stringify([t1,t2])]);
  Object.assign(process.env,{PROVIDERS:"benchfixture",BENCHFIXTURE_BASE_URL:"https://benchmark.invalid/v1",BENCHFIXTURE_MODEL:"fixture-v1",
    BENCHFIXTURE_API_KEY:"synthetic-not-a-secret",EVAL_BENCHMARK_DEPLOYMENT_REVISION:id(20),DAILY_MODEL_CALLS_LIMIT:"150",EVAL_GATE_MIN_PASS:"1"});
  const original=globalThis.fetch; let requests=0, unexpected=0;
  globalThis.fetch=async(input,init)=>{
    if(String(input)==="https://benchmark.invalid/v1/models") return Response.json({data:[{id:process.env.BENCHFIXTURE_MODEL}]});
    if(String(input)!=="https://benchmark.invalid/v1/chat/completions"||init?.method!=="POST"){unexpected++;throw new Error("Unexpected synthetic destination");}
    requests++;
    return Response.json({choices:[{message:{role:"assistant",content:"fixture answer"}}],usage:{prompt_tokens:2,completion_tokens:2}});
  };
  const latest=async()=> (await pool.query("SELECT benchmark_case_id AS b,benchmark_context_id AS c,passed,failed,trigger FROM suite_runs WHERE suite_id=$1 ORDER BY finished_at DESC,id DESC LIMIT 1",[suite])).rows[0];
  const {dispatchAction}=await import("../../src/lib/board-actions.ts");
  const [workspace]=await db.select().from(workspaces).where(eq(workspaces.id,w));
  const run=async()=>{ await dispatchAction({workspace,actor:null,body:{action:"runSuite",suiteId:suite},request:new NextRequest("http://localhost/api/board")}); return latest(); };
  try {
    const first=await run(); assert.match(first.b,/^[0-9a-f]{64}$/);assert.match(first.c,/^[0-9a-f]{64}$/);assert.equal(first.passed,2);
    const argv=process.argv; const log=console.log; const stdout:string[]=[];
    try {
      process.argv=[argv[0],"scripts/eval-gate.ts","--suite","Opaque benchmark fixture","--json","--require-complete"];
      console.log=(...items:unknown[])=>{ stdout.push(items.map(String).join(" ")); };
      await import("../../scripts/eval-gate.ts");
    } finally { process.argv=argv; console.log=log; }
    assert.equal(process.exitCode,0);
    const report=JSON.parse(stdout[stdout.length-1]);
    assert.equal(report.suites[0].benchmarkCaseId,first.b);assert.equal(report.suites[0].benchmarkContextId,first.c);
    assert.equal(report.suites[0].verdict,"PASS");assert.doesNotMatch(JSON.stringify(report),/synthetic-not-a-secret|benchmark\.invalid|Synthetic case one|fixture answer/);
    const ci=await latest();assert.equal(ci.trigger,"ci");assert.equal(ci.b,first.b);assert.equal(ci.c,first.c);
    // Change the next benchmark during the first actual queue dispatch. Both tasks still belong to the start snapshot.
    const calls=await runQueuedBenchmark(pool,w,suite,id(30),'SUCCEEDED',async()=>{
      await pool.query("UPDATE eval_suites SET task_ids=$1::jsonb WHERE id=$2",[JSON.stringify([t2,t1]),suite]);
    });
    const queued=await latest(); assert.equal(calls,2); assert.equal(queued.trigger,'queue'); assert.equal(queued.passed,2);
    assert.equal(queued.b,first.b); assert.equal(queued.c,ci.c);
    const reordered=await run();
    assert.notEqual(reordered.b,queued.b);
    const same=await runQueuedBenchmark(pool,w,suite,id(31),'SUCCEEDED',async()=>{});
    const nextQueue=await latest(); assert.equal(same,2); assert.equal(nextQueue.trigger,'queue'); assert.equal(nextQueue.b,reordered.b); assert.equal(nextQueue.c,reordered.c);
    const count=async()=>(await pool.query("SELECT count(*)::int n FROM suite_runs WHERE suite_id=$1",[suite])).rows[0].n;
    const before=await count();
    const cancelled=await runQueuedBenchmark(pool,w,suite,id(32),'CANCELLED',async()=>{
      await pool.query("UPDATE jobs SET status='CANCELLED' WHERE id=$1 AND status='RUNNING'",[id(32)]);
    });
    assert.equal(cancelled,1); assert.equal(await count(),before,'lost ownership must not publish aggregate evidence');
    assert.notEqual(reordered.b,first.b);assert.equal(reordered.c,first.c);
    await pool.query("UPDATE eval_tasks SET expected='not present' WHERE id=$1",[t1]);const changed=await run();
    assert.notEqual(changed.b,reordered.b);assert.equal(changed.failed,1);
    await pool.query("DELETE FROM eval_tasks WHERE id=$1",[t1]);const missing=await run();assert.notEqual(missing.b,changed.b);
    await pool.query("UPDATE agents SET instructions='Changed synthetic instructions' WHERE id=$1",[a]);const newSeat=await run();
    assert.equal(newSeat.b,missing.b);assert.notEqual(newSeat.c,missing.c);
    process.env.BENCHFIXTURE_MODEL="fixture-v2";process.env.EVAL_BENCHMARK_DEPLOYMENT_REVISION=id(21);const newModel=await run();
    assert.equal(newModel.b,newSeat.b);assert.notEqual(newModel.c,newSeat.c);
    assert.equal(await runQueuedBenchmark(pool,w,suite,id(33),'SUCCEEDED',async()=>{}),1);
    const changedQueue=await latest(); assert.equal(changedQueue.b,newModel.b);assert.equal(changedQueue.c,newModel.c);assert.notEqual(changedQueue.c,ci.c);
    delete process.env.EVAL_BENCHMARK_DEPLOYMENT_REVISION;const unknown=await run();assert.equal(unknown.c,null);
    assert.equal(await runQueuedBenchmark(pool,w,suite,id(34),'SUCCEEDED',async()=>{}),1);
    const unknownQueue=await latest();assert.equal(unknownQueue.b,unknown.b);assert.equal(unknownQueue.c,null);
    assert.equal(requests,12);assert.equal(unexpected,0);
    console.log("PASS immutable manual/queue/CI benchmark inputs, mid-run changes, ownership loss, historical task/seat/model changes and unknown configuration");
  } finally { globalThis.fetch=original; }
}
