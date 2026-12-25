/** Real PostgreSQL disposable-manual-suite fixture. No model, queue consumer, network provider, or real tenant. */
import assert from "node:assert/strict";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { workspaces } from "../../src/db/schema.ts";
import { persistManualSuiteEvidence } from "../../src/lib/manual-suite-evidence.ts";

const runId = process.env.GITHUB_RUN_ID ?? "", runAttempt = process.env.GITHUB_RUN_ATTEMPT ?? "";
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    process.env.RUNNER_OS !== "Linux" || !/^\d+$/.test(runId) || !/^\d+$/.test(runAttempt) ||
    process.env.AROVA_SMOKE_PROJECT !== "arova-smoke-" + runId + "-" + runAttempt + "-restore" ||
    process.env.SCHEDULER_WORKER !== "off" ||
    process.env.DATABASE_URL !== "postgresql://arova:arova_smoke_fixture@db:5432/arova_manual_suite_fixture") {
  throw new Error("Only run this check in the disposable hosted manual suite fixture.");
}
const { db, pool } = await import("../../src/db/index.ts");
const id = (n: number) => "ef000000-0000-4000-8000-" + String(n).padStart(12, "0");
const workspaceId = id(1), agentId = id(2), suiteId = id(3), otherWorkspace = id(4);
const day = (n: number) => new Date(Date.UTC(2040, 0, n));
const counts = { passed: 1, failed: 0, skipped: 0, errored: 0, modelCalls: 1 };
const sample = { workspaceId, agentId, suiteId, status: "COMPLETE" as const, counts, expectedTaskCount: 1,
  availableTaskCount: 1, startedAt: day(2), finishedAt: day(3), callCeiling: 1 };
const evidence = async () => (await pool.query(`
  SELECT status, passed, started_at, (SELECT count(*)::int FROM suite_runs WHERE suite_id=$1) AS h,
  (SELECT count(*)::int FROM events WHERE workspace_id=$2 AND type='suite.ran') AS e FROM eval_suites WHERE id=$1
`, [suiteId, workspaceId])).rows[0];
const diagnostic = /^Manual suite completion could not be confirmed\./;
try {
  const guard = (await pool.query(`SELECT current_database()='arova_manual_suite_fixture' AND
    (SELECT count(*) FROM workspaces)=1 AND EXISTS(SELECT 1 FROM workspaces WHERE id='ca000000-0000-4000-8000-000000000001' AND paused_at IS NOT NULL)
    AND (SELECT count(*) FROM jobs)=0 AND (SELECT count(*) FROM worker_heartbeats)=0 AS safe`)).rows[0];
  assert.equal(guard.safe, true);
  await pool.query("INSERT INTO workspaces(id,name) VALUES ($1,'Synthetic evaluation'),($2,'Other synthetic workspace')", [workspaceId, otherWorkspace]);
  await pool.query("INSERT INTO agents(id,workspace_id,name,role,provider) VALUES ($1,$2,'Fixture seat','test','local')", [agentId, workspaceId]);
  await pool.query("INSERT INTO eval_suites(id,workspace_id,agent_id,name,task_ids,call_ceiling) VALUES ($1,$2,$3,'Fixture suite','[]'::jsonb,1)", [suiteId,workspaceId,agentId]);
  // User-facing board entry point with no tasks and a local seat; no model can be called.
  const { dispatchAction } = await import("../../src/lib/board-actions.ts");
  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  const response = await dispatchAction({workspace, actor:null, body:{action:"runSuite", suiteId},
    request:new NextRequest("http://localhost/api/board")});
  assert.deepEqual(response.result?.suite, { id:suiteId, name:"Fixture suite", status:"SKIPPED",
    passed:0,failed:0,skipped:0,errored:0,modelCalls:0,passRate:null,callCeiling:1 });
  const empty = (await pool.query("SELECT trigger,expected_task_count,available_task_count,gate_verdict FROM suite_runs WHERE suite_id=$1",[suiteId])).rows;
  assert.deepEqual(empty,[{trigger:"person",expected_task_count:0,available_task_count:0,gate_verdict:null}]);
  // A later-started summary remains visible, but the earlier halted run gets independent history and audit.
  await persistManualSuiteEvidence(db,sample);
  const halt = {...sample,startedAt:day(1),status:"STOPPED_EARLY" as const,counts:{...counts,passed:0,errored:1}};
  assert.equal((await persistManualSuiteEvidence(db,halt))?.status,"STOPPED_EARLY");
  const stable = await evidence();
  assert.deepEqual(stable,{status:"COMPLETE",passed:1,started_at:day(2),h:3,e:3});
  assert.deepEqual((await pool.query("SELECT status,errored,gate_verdict FROM suite_runs WHERE suite_id=$1 AND started_at=$2",[suiteId,day(1)])).rows,
    [{status:"STOPPED_EARLY",errored:1,gate_verdict:null}]);
  for (const overrides of [{workspaceId:otherWorkspace},{agentId:id(99)},{suiteId:id(98)}]) {
    assert.equal(await persistManualSuiteEvidence(db,{...sample,...overrides}),null);
  }
  await pool.query("UPDATE agents SET deleted_at=now() WHERE id=$1",[agentId]);
  assert.equal(await persistManualSuiteEvidence(db,sample),null);
  await pool.query("UPDATE agents SET deleted_at=NULL WHERE id=$1",[agentId]);
  assert.deepEqual(await evidence(),stable);
  // Database-level refusal after SQL execution must leave the earlier summary/history/audit intact.
  const later = {...sample,startedAt:day(4),finishedAt:day(5)};
  for (const table of ["suite_runs","events"] as const) {
    await pool.query(`ALTER TABLE ${table} ADD CONSTRAINT manual_smoke_refusal CHECK(workspace_id<>'${workspaceId}'::uuid) NOT VALID`);
    await assert.rejects(persistManualSuiteEvidence(db,later),{ message:diagnostic });
    await pool.query(`ALTER TABLE ${table} DROP CONSTRAINT manual_smoke_refusal`);
    assert.deepEqual(await evidence(),stable);
  }
  // Real commit with a simulated lost acknowledgement. Report uncertainty, never replay.
  let calls=0;
  const lostAck = { transaction: async (fn: Parameters<NodePgDatabase["transaction"]>[0]) => {
    calls++; await db.transaction(fn); throw new Error("synthetic lost commit acknowledgement");
  }} as Pick<NodePgDatabase,"transaction">;
  await assert.rejects(persistManualSuiteEvidence(lostAck,later),{ message:diagnostic });
  assert.equal(calls,1);
  assert.deepEqual(await evidence(),{status:"COMPLETE",passed:1,started_at:day(4),h:4,e:4});
  const { checkBenchmarkWriters } = await import("./eval-benchmark-smoke.ts");
  await checkBenchmarkWriters();
  console.log("PASS manual evaluation completion: board entry, scoped atomic writes, stale summary protection, rollback and uncertain commit");
} finally { await pool.end(); }
