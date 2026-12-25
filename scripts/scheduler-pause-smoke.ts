/** Real scheduler pause/resume and pause-vs-claim race in an isolated hosted CI clone only. */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const runId = process.env.GITHUB_RUN_ID ?? "";
const attempt = process.env.GITHUB_RUN_ATTEMPT ?? "";
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    process.env.RUNNER_OS !== "Linux" || !/^\d+$/.test(runId) || !/^\d+$/.test(attempt) ||
    process.env.AROVA_SMOKE_PROJECT !== "arova-smoke-" + runId + "-" + attempt + "-restore" ||
    process.env.SCHEDULER_WORKER !== "off" ||
    process.env.DATABASE_URL !== "postgresql://arova:arova_smoke_fixture@db:5432/arova_scheduler_pause_fixture") {
  throw new Error("Only run this check in the disposable hosted scheduler pause fixture.");
}
const { pool } = await import("../src/db/index.ts");
const { tickAllWorkspaces, tickWorkspaceOnLoad } = await import("../src/lib/routine-runner.ts");

const originalWorkspace = "ca000000-0000-4000-8000-000000000001";
const originalAgent = "ca000000-0000-4000-8000-000000000002";
const id = (n: number) => "cb000000-0000-4000-8000-" + String(n).padStart(12, "0");
const activeWorkspace = id(1), activeAgent = id(2), raceWorkspace = id(3), raceAgent = id(4);

async function addWorkspace(workspace: string, agent: string, label: string) {
  await pool.query("INSERT INTO public.workspaces (id,name,timezone) VALUES ($1::uuid,$2,'UTC')", [workspace, label]);
  // Both synthetic agents are paused so the inline fallback, if admitted, fails locally before
  // reaching a provider. No delivery channels, credentials, subscriptions or consumer exist.
  await pool.query("INSERT INTO public.agents (id,workspace_id,name,role,status) VALUES ($1::uuid,$2::uuid,'Fixture agent','fixture','PAUSED')", [agent, workspace]);
}

async function addSchedules(workspace: string, agent: string, n: number, full = true) {
  await pool.query(`
    INSERT INTO public.routines (id,workspace_id,agent_id,name,description,schedule,timezone,enabled,next_run_at)
    VALUES ($1::uuid,$2::uuid,$3::uuid,'Unanchored fixture','Fixture only','Every hour','UTC',true,NULL)
  `, [id(n), workspace, agent]);
  await pool.query(`
    INSERT INTO public.watches (id,workspace_id,title,url,cadence,enabled,next_check_at)
    VALUES ($1::uuid,$2::uuid,'Due fixture','https://example.invalid','Every hour',true,now()-interval '5 minutes')
  `, [id(n + 1), workspace]);
  if (!full) return;
  await pool.query(`
    INSERT INTO public.routines (id,workspace_id,agent_id,name,description,schedule,timezone,enabled,next_run_at)
    VALUES ($1::uuid,$2::uuid,$3::uuid,'Overdue inline fixture','Fixture only','Every hour','UTC',true,now()-interval '5 minutes')
  `, [id(n + 2), workspace, agent]);
  await pool.query(`
    INSERT INTO public.digests (id,workspace_id,cadence,enabled,next_send_at)
    VALUES ($1::uuid,$2::uuid,'Every hour',true,now()-interval '5 minutes')
  `, [id(n + 3), workspace]);
  await pool.query(`
    INSERT INTO public.eval_suites (id,workspace_id,agent_id,name,cadence,next_run_at)
    VALUES ($1::uuid,$2::uuid,$3::uuid,'Due eval fixture','Every hour',now()-interval '5 minutes')
  `, [id(n + 4), workspace, agent]);
}

async function snapshot(workspace: string) {
  const result = await pool.query(`
    SELECT
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.routines r WHERE workspace_id=$1::uuid) AS routines,
      (SELECT jsonb_agg(to_jsonb(w) ORDER BY w.id) FROM public.watches w WHERE workspace_id=$1::uuid) AS watches,
      (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM public.digests d WHERE workspace_id=$1::uuid) AS digests,
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.eval_suites e WHERE workspace_id=$1::uuid) AS evals,
      (SELECT jsonb_agg(to_jsonb(j) ORDER BY j.id) FROM public.jobs j WHERE workspace_id=$1::uuid) AS jobs,
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.runs r WHERE workspace_id=$1::uuid) AS runs,
      (SELECT count(*)::int FROM public.events WHERE workspace_id=$1::uuid) AS events,
      (SELECT count(*)::int FROM public.run_steps WHERE workspace_id=$1::uuid) AS steps
  `, [workspace]);
  return result.rows[0];
}

async function assertAdmitted(workspace: string) {
  const result = await pool.query(`
    SELECT
      (SELECT count(*) FROM public.routines WHERE workspace_id=$1::uuid AND next_run_at>now())=2
      AND (SELECT count(*) FROM public.routines WHERE workspace_id=$1::uuid AND name='Unanchored fixture' AND last_run_at IS NULL)=1
      AND (SELECT count(*) FROM public.routines WHERE workspace_id=$1::uuid AND name='Overdue inline fixture' AND last_run_at IS NOT NULL AND last_status='FAILED')=1
      AND (SELECT count(*) FROM public.watches WHERE workspace_id=$1::uuid AND next_check_at>now())=1
      AND (SELECT count(*) FROM public.digests WHERE workspace_id=$1::uuid AND next_send_at>now())=1
      AND (SELECT count(*) FROM public.eval_suites WHERE workspace_id=$1::uuid AND next_run_at>now())=1
      AND (SELECT count(*) FROM public.jobs WHERE workspace_id=$1::uuid)=3
      AND (SELECT count(DISTINCT kind) FROM public.jobs WHERE workspace_id=$1::uuid AND kind IN ('watch_check','digest','eval_suite') AND status='QUEUED'
             AND attempts=0 AND worker_id IS NULL AND lease_until IS NULL)=3
      AND (SELECT count(*) FROM public.runs WHERE workspace_id=$1::uuid)=1
      AND EXISTS (SELECT 1 FROM public.runs WHERE workspace_id=$1::uuid AND status='FAILED' AND summary LIKE '%paused%')
      AND NOT EXISTS (SELECT 1 FROM public.run_steps WHERE workspace_id=$1::uuid AND title='Calling the model') AS admitted
  `, [workspace]);
  assert.equal(result.rows[0]?.admitted, true, "one inline refusal and three inert queued occurrences admitted");
}

try {
  const fixture = await pool.query(`
    SELECT current_database() = 'arova_scheduler_pause_fixture'
      AND (SELECT count(*) FROM public.workspaces)=1
      AND EXISTS (SELECT 1 FROM public.workspaces WHERE id=$1::uuid AND paused_at IS NOT NULL)
      AND (SELECT count(*) FROM public.agents)=1
      AND EXISTS (SELECT 1 FROM public.agents WHERE id=$2::uuid AND workspace_id=$1::uuid)
      AND (SELECT count(*) FROM public.routines)=0 AND (SELECT count(*) FROM public.watches)=0
      AND (SELECT count(*) FROM public.digests)=0 AND (SELECT count(*) FROM public.eval_suites)=0
      AND (SELECT count(*) FROM public.runs)=0 AND (SELECT count(*) FROM public.jobs)=0
      AND (SELECT count(*) FROM public.worker_heartbeats)=0 AND (SELECT count(*) FROM public.channels)=0
      AND (SELECT count(*) FROM public.credentials)=0 AND (SELECT count(*) FROM public.model_usage)=0 AS fixture
  `, [originalWorkspace, originalAgent]);
  assert.equal(fixture.rows[0]?.fixture, true, "expected only the isolated recovery clone");
  await pool.query("UPDATE public.agents SET status='PAUSED' WHERE id=$1::uuid", [originalAgent]);
  await addWorkspace(activeWorkspace, activeAgent, "Active synthetic workspace");
  await addSchedules(originalWorkspace, originalAgent, 10);
  await addSchedules(activeWorkspace, activeAgent, 20);

  const pausedBefore = await snapshot(originalWorkspace);
  assert.equal(await tickWorkspaceOnLoad(originalWorkspace), true);
  assert.deepEqual(await snapshot(originalWorkspace), pausedBefore, "board fallback cannot anchor or claim paused schedules");
  assert.deepEqual(await tickAllWorkspaces("worker", { wait: true }), { ok: true, workspaces: 1, claimed: 4, reaped: 0 });
  assert.deepEqual(await snapshot(originalWorkspace), pausedBefore, "global clock must leave every paused scheduling record unchanged");
  await assertAdmitted(activeWorkspace);
  const activeOnce = await snapshot(activeWorkspace);
  assert.deepEqual(await tickAllWorkspaces("cron", { wait: true }), { ok: true, workspaces: 0, claimed: 0, reaped: 0 });
  assert.deepEqual(await snapshot(activeWorkspace), activeOnce, "active workspace must not duplicate an occurrence");
  assert.deepEqual(await snapshot(originalWorkspace), pausedBefore);

  await pool.query("UPDATE public.workspaces SET paused_at=NULL WHERE id=$1::uuid", [originalWorkspace]);
  assert.deepEqual(await tickAllWorkspaces("worker", { wait: true }), { ok: true, workspaces: 1, claimed: 4, reaped: 0 });
  await assertAdmitted(originalWorkspace);
  const resumedOnce = await snapshot(originalWorkspace);
  assert.equal(await tickWorkspaceOnLoad(originalWorkspace), true);
  assert.deepEqual(await tickAllWorkspaces("cron", { wait: true }), { ok: true, workspaces: 0, claimed: 0, reaped: 0 });
  assert.deepEqual(await snapshot(originalWorkspace), resumedOnce, "resume catches up once without duplicate occurrence");
  assert.deepEqual(await snapshot(activeWorkspace), activeOnce, "resume of another workspace must not disturb admitted work");

  // A concurrent pause wins after the initial active-workspace read but before the anchor/claim.
  // Hold the workspace UPDATE lock, then run the real board fallback until its SHARE predicate
  // waits. Commit the pause and verify the predicate rechecks the new row without any mutation.
  await addWorkspace(raceWorkspace, raceAgent, "Synthetic pause race");
  await addSchedules(raceWorkspace, raceAgent, 30, false);
  const raceBefore = await snapshot(raceWorkspace);
  const pauseClient = await pool.connect();
  let pending: Promise<{ value?: boolean; error?: unknown }> | undefined;
  let observedLock = false;
  try {
    await pauseClient.query("BEGIN");
    await pauseClient.query("UPDATE public.workspaces SET paused_at=now() WHERE id=$1::uuid", [raceWorkspace]);
    pending = tickWorkspaceOnLoad(raceWorkspace).then(value => ({ value }), error => ({ error }));
    for (let i = 0; i < 80; i++) {
      const waiting = await pool.query(`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
          AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND lower(query) LIKE '%for share%') AS waiting
      `);
      if (waiting.rows[0]?.waiting) { observedLock = true; break; }
      await delay(75);
    }
    await pauseClient.query("COMMIT");
  } catch (error) {
    await pauseClient.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { pauseClient.release(); }
  assert.ok(pending);
  const outcome = await pending;
  if (outcome.error) throw outcome.error;
  assert.equal(outcome.value, true);
  assert.equal(observedLock, true, "actual scheduler mutation must wait on a concurrently paused workspace row");
  assert.deepEqual(await snapshot(raceWorkspace), raceBefore, "pause committed before claim, so no anchor or watch claim is allowed");
  const noExternalCalls = await pool.query(`
    SELECT (SELECT count(*) FROM public.model_usage)=0
      AND (SELECT count(*) FROM public.worker_heartbeats)=0
      AND (SELECT count(*) FROM public.external_effects)=0 AS safe
  `);
  assert.equal(noExternalCalls.rows[0]?.safe, true);
  console.log("PASS paused workspaces keep due times, active/resumed work claims once, concurrent pause blocks scheduling; no provider or queue execution");
} finally {
  await pool.end().catch(() => {});
}
