/**
 * Disposable hosted Compose smoke only. Test the real scheduler and authenticated cron route
 * against a separate synthetic clone while the schema is incomplete, then repair that fixture
 * and verify the same process resumes intake. Never point this at a deployment database.
 */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { eq } from "drizzle-orm";

const runId = process.env.GITHUB_RUN_ID ?? "";
const attempt = process.env.GITHUB_RUN_ATTEMPT ?? "";
const expectedProject = "arova-smoke-" + runId + "-" + attempt + "-restore";
const secret = "arova_scheduler_smoke_fixture";
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    process.env.RUNNER_OS !== "Linux" || !/^\d+$/.test(runId) || !/^\d+$/.test(attempt) ||
    process.env.AROVA_SMOKE_PROJECT !== expectedProject || process.env.SCHEDULER_WORKER !== "off" ||
    process.env.CRON_SECRET !== secret ||
    process.env.DATABASE_URL !== "postgresql://arova:arova_smoke_fixture@db:5432/arova_scheduler_fixture") {
  throw new Error("Only run this check in the disposable hosted scheduler smoke fixture.");
}

// Do not even import application database/runner modules before the CI-only synthetic target guard.
const { pool, db } = await import("../src/db/index.ts");
const { runs, jobs } = await import("../src/db/schema.ts");
const { countLongRunningRuns, longRunningRunPredicateAt } = await import("../src/lib/run-age-observation.ts");
const { stalledJobPredicate } = await import("../src/lib/queue-status-sql.ts");
const { tickAllWorkspaces, tickWorkspaceOnLoad } = await import("../src/lib/routine-runner.ts");
const { GET, POST } = await import("../src/app/api/cron/route.ts");
const { NextRequest } = await import("next/server");

const workspace = "ca000000-0000-4000-8000-000000000001";
const agent = "ca000000-0000-4000-8000-000000000002";
const message = "ca000000-0000-4000-8000-000000000003";
const run = "ca000000-0000-4000-8000-000000000006";
const watch = "ca000000-0000-4000-8000-000000000007";
const cronRequest = (method: "GET" | "POST", token: string) =>
  new NextRequest("http://fixture.invalid/api/cron", { method, headers: { Authorization: "Bearer " + token } });

async function snapshot() {
  const result = await pool.query(`
    SELECT
      (SELECT status FROM public.runs WHERE id = $1::uuid) AS run_status,
      (SELECT completed_at::text FROM public.runs WHERE id = $1::uuid) AS run_completed,
      (SELECT summary FROM public.runs WHERE id = $1::uuid) AS run_summary,
      (SELECT next_check_at::text FROM public.watches WHERE id = $2::uuid) AS watch_due,
      (SELECT last_checked_at::text FROM public.watches WHERE id = $2::uuid) AS watch_checked,
      (SELECT count(*)::int FROM public.jobs) AS jobs,
      (SELECT count(*)::int FROM public.run_steps) AS steps,
      (SELECT count(*)::int FROM public.events) AS events,
      (SELECT jsonb_agg(to_jsonb(h) ORDER BY h.source) FROM public.scheduler_heartbeats h) AS scheduler_heartbeats,
      (SELECT count(*)::int FROM public.worker_heartbeats) AS queue_heartbeats
  `, [run, watch]);
  return result.rows[0];
}

try {
  // Independently verify the fixed database and synthetic rows; no writable routines, digests, evals
  // or queue consumer exist. The only scheduled fixture is an inert watch which enqueues a job
  // but cannot perform an observation without a separate queue worker.
  const target = await pool.query(`
    SELECT current_database() = 'arova_scheduler_fixture'
      AND (SELECT count(*) FROM public.workspaces) = 1
      AND EXISTS (SELECT 1 FROM public.workspaces WHERE id = $1::uuid AND paused_at IS NOT NULL)
      AND (SELECT count(*) FROM public.agents) = 1
      AND EXISTS (SELECT 1 FROM public.agents WHERE id = $2::uuid AND workspace_id = $1::uuid)
      AND (SELECT count(*) FROM public.messages) = 1
      AND EXISTS (SELECT 1 FROM public.messages WHERE id = $3::uuid AND workspace_id = $1::uuid)
      AND (SELECT count(*) FROM public.routines) = 0
      AND (SELECT count(*) FROM public.watches) = 0
      AND (SELECT count(*) FROM public.digests) = 0
      AND (SELECT count(*) FROM public.eval_suites) = 0
      AND (SELECT count(*) FROM public.runs) = 0
      AND (SELECT count(*) FROM public.jobs) = 0
      AND (SELECT count(*) FROM public.worker_heartbeats) = 0 AS fixture
  `, [workspace, agent, message]);
  assert.equal(target.rows[0]?.fixture, true, "expected only the isolated synthetic scheduler fixture");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE public.workspaces SET paused_at = NULL WHERE id = $1::uuid", [workspace]);
    await client.query(`
      INSERT INTO public.runs (id, workspace_id, agent_id, title, status, started_at)
      VALUES ($1::uuid, $2::uuid, $3::uuid, 'Synthetic unverified old run', 'RUNNING', now() - interval '1 hour')
    `, [run, workspace, agent]);
    await client.query(`
      INSERT INTO public.watches (id, workspace_id, title, url, cadence, enabled, next_check_at)
      VALUES ($1::uuid, $2::uuid, 'Synthetic due watch', 'https://example.invalid', 'Every hour', true, now() - interval '5 minutes')
    `, [watch, workspace]);
    // Pick a required column that the limited Compose DB check does not check.
    await client.query("ALTER TABLE public.eval_suites RENAME COLUMN name TO smoke_scheduler_held_name");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }

  const before = await snapshot();
  assert.equal(before.run_status, "RUNNING");
  assert.equal(before.jobs, 0);
  assert.equal(before.queue_heartbeats, 0);
  assert.deepEqual(await tickAllWorkspaces("worker", { recordWorkerStart: true, wait: true }), { ok: false });
  assert.equal(await tickWorkspaceOnLoad(workspace), false);
  assert.equal((await POST(cronRequest("POST", "wrong-fixture"))).status, 401, "cron authentication is unchanged");
  const blocked = await POST(cronRequest("POST", secret));
  assert.equal(blocked.status, 503, "authorized cron must report schema unavailability");
  assert.equal(blocked.headers.get("cache-control"), "no-store");
  assert.deepEqual(await blocked.json(), { ok: false, error: "Database schema is not ready." });
  assert.deepEqual(await snapshot(), before, "schema refusal must not claim, mutate any run, audit or write a fresh heartbeat");

  // Repair only our isolated fixture. The same module/process must admit the next pass, without
  // restarting a server or worker; no negative readiness latch or stale cached positive.
  await pool.query("ALTER TABLE public.eval_suites RENAME COLUMN smoke_scheduler_held_name TO name");
  assert.deepEqual(await tickAllWorkspaces("worker", { recordWorkerStart: true, wait: true }),
    { ok: true, workspaces: 1, claimed: 1, reaped: 0 });
  const after = await snapshot();
  assert.equal(after.run_status, "RUNNING", "schema recovery resumes intake without asserting an unsupported run outcome");
  assert.equal(after.run_completed, before.run_completed);
  assert.equal(after.run_summary, before.run_summary);
  assert.equal(after.steps, before.steps);
  assert.equal(after.events, before.events);
  assert.notEqual(after.watch_due, before.watch_due);
  assert.ok(Date.parse(after.watch_due) > Date.now(), "admitted tick advances the watch to a future occurrence");
  assert.equal(after.jobs, 1);
  assert.equal(after.queue_heartbeats, 0);
  const queued = await pool.query(`
    SELECT count(*)::int AS jobs FROM public.jobs
    WHERE workspace_id = $1::uuid AND subject_id = $2::uuid AND kind = 'watch_check'
      AND status = 'QUEUED' AND attempts = 0 AND worker_id IS NULL AND lease_until IS NULL
  `, [workspace, watch]);
  assert.equal(queued.rows[0]?.jobs, 1, "only inert queue fixture is claimed, not executed");
  assert.equal(await tickWorkspaceOnLoad(workspace), true);
  const recovered = await GET(cronRequest("GET", secret));
  assert.equal(recovered.status, 200);
  const result = await recovered.json();
  assert.equal(result.ok, true);
  assert.equal(result.claimed, 0);
  assert.equal(result.reaped, 0);
  assert.equal((await snapshot()).jobs, 1, "recovery must not duplicate a claimed occurrence");
  const beats = await pool.query(`
    SELECT count(*)::int AS sources FROM public.scheduler_heartbeats
    WHERE source IN ('worker', 'cron') AND ticks > 0
  `);
  assert.equal(beats.rows[0]?.sources, 2, "only admitted ticks advertise successful scheduling");
  console.log("PASS scheduler schema guard refused board/worker/cron intake without mutations; same-process recovery resumed one inert occurrence and preserved unverified run history");

  // Separate synthetic worker/job lease (no actual consumer) plus unlinked old runs and
  // cross-workspace history. Age observations cover all rows, not only the board window.
  const id = (n: number) => "ed000000-0000-4000-8000-" + String(n).padStart(12, "0");
  const foreign = id(1), foreignAgent = id(2), routine = id(3), currentRun = id(4), expiredRun = id(5),
    terminalRace = id(6), boundary = id(7), recent = id(8), terminal = id(9), otherRun = id(10),
    currentJob = id(11), expiredJob = id(12);
  const checkedAt: Date = (await pool.query("SELECT now() AS now")).rows[0].now;
  const cutoff = new Date(checkedAt.getTime() - 15 * 60_000);
  const young = new Date(cutoff.getTime() + 1);
  await pool.query("INSERT INTO public.workspaces(id,name,paused_at) VALUES ($1,'Synthetic foreign workspace',now())", [foreign]);
  await pool.query("INSERT INTO public.agents(id,workspace_id,name,role,provider,status) VALUES ($1,$2,'Foreign fixture seat','fixture','local','PAUSED')", [foreignAgent, foreign]);
  await pool.query("UPDATE public.agents SET provider='local',status='PAUSED' WHERE id=$1", [agent]);
  await pool.query("INSERT INTO public.routines(id,workspace_id,agent_id,name,description,schedule,enabled,last_status,last_run_at) VALUES ($1,$2,$3,'Synthetic old routine','fixture','Every hour',false,'RUNNING',now()-interval '1 hour')", [routine, workspace, agent]);
  await pool.query("INSERT INTO public.runs(id,workspace_id,agent_id,routine_id,title,status,initiator,started_at) VALUES ($1,$2,$3,$4,'Synthetic current lease run','RUNNING','routine',now()-interval '1 hour')", [currentRun, workspace, agent, routine]);
  for (const [runId, startedAt, status] of [
    [expiredRun, new Date(cutoff.getTime()-1000), "RUNNING"],
    [terminalRace, new Date(cutoff.getTime()-1000), "RUNNING"],
    [boundary, cutoff, "RUNNING"],
    [recent, young, "RUNNING"],
    [terminal, cutoff, "COMPLETED"],
  ] as const) {
    await pool.query("INSERT INTO public.runs(id,workspace_id,agent_id,title,status,started_at,completed_at) VALUES ($1,$2,$3,'Synthetic age fixture',$4,$5,CASE WHEN $4='COMPLETED' THEN now() ELSE NULL END)", [runId, workspace, agent, status, startedAt]);
  }
  await pool.query("INSERT INTO public.runs(id,workspace_id,agent_id,title,status,started_at) VALUES ($1,$2,$3,'Foreign age fixture','RUNNING',$4)", [otherRun, foreign, foreignAgent, cutoff]);
  await pool.query("INSERT INTO public.runs(workspace_id,agent_id,title,status,started_at) SELECT $1,$2,'Synthetic older history','RUNNING',$3 FROM generate_series(1,61)", [workspace, agent, cutoff]);
  await pool.query("INSERT INTO public.worker_heartbeats(id,pid,last_seen_at) VALUES ('synthetic-other-worker',0,now())");
  await pool.query(`
    INSERT INTO public.jobs(id,workspace_id,kind,subject_id,status,attempts,worker_id,lease_until,run_id) VALUES
      ($1,$3,'routine',$4,'RUNNING',1,'synthetic-other-worker',now()+interval '10 minutes',NULL),
      ($2,$3,'routine',$4,'RUNNING',2,'synthetic-other-worker',now()-interval '10 minutes',$5)
  `, [currentJob, expiredJob, workspace, routine, expiredRun]);
  const observedCount = await countLongRunningRuns(db, workspace, checkedAt);
  assert.equal(observedCount, 66, "long-running observation is unwindowed and excludes terminal/recent rows");
  assert.equal(await countLongRunningRuns(db, foreign, checkedAt), 1, "foreign workspace observations remain separately scoped");
  const flags = await db.select({ id: runs.id, longRunning: longRunningRunPredicateAt(checkedAt) }).from(runs)
    .where(eq(runs.workspaceId, workspace));
  assert.equal(flags.find(r => r.id === boundary)?.longRunning, true);
  assert.equal(flags.find(r => r.id === recent)?.longRunning, false);
  assert.equal(flags.find(r => r.id === terminal)?.longRunning, false);
  const leases = await db.select({ id: jobs.id, stalled: stalledJobPredicate }).from(jobs).where(eq(jobs.workspaceId, workspace));
  assert.equal(leases.find(j => j.id === currentJob)?.stalled, false);
  assert.equal(leases.find(j => j.id === expiredJob)?.stalled, true);

  const history = async () => (await pool.query(`
    SELECT (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.runs r) AS runs,
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM public.routines r) AS routines,
      (SELECT jsonb_agg(to_jsonb(j) ORDER BY j.id) FROM public.jobs j) AS jobs,
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM public.run_steps s) AS steps,
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.events e) AS events,
      (SELECT count(*)::int FROM public.model_usage) AS usage
  `)).rows[0];
  const uncertainBefore = await history();
  assert.equal(await tickWorkspaceOnLoad(workspace), true);
  assert.deepEqual(await tickAllWorkspaces("worker", { wait: true }), { ok: true, workspaces: 0, claimed: 0, reaped: 0 });
  assert.deepEqual(await history(), uncertainBefore, "both scheduler paths preserve every old RUNNING record, routine status, lease and audit regardless of worker presence");

  // Terminal competition: another connection has an explicit terminal write in flight.
  // The clock must not lock or overwrite that run; its pass completes before the writer commits.
  const terminalClient = await pool.connect();
  let competing: Promise<{ value?: boolean; error?: unknown }> | undefined;
  try {
    await terminalClient.query("BEGIN");
    await terminalClient.query("UPDATE public.runs SET status='CANCELLED',completed_at=now(),summary='Synthetic explicit stop' WHERE id=$1 AND workspace_id=$2 AND status='RUNNING'", [terminalRace, workspace]);
    competing = tickWorkspaceOnLoad(workspace).then(value => ({ value }), error => ({ error }));
    const outcome = await Promise.race([competing, delay(5000, { timeout: true }, { ref: false })]);
    assert.deepEqual(outcome, { value: true }, "scheduler does not contend with terminal run writer");
    await terminalClient.query("COMMIT");
  } catch (error) {
    await terminalClient.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    terminalClient.release();
    if (competing) await competing;
  }
  assert.equal(await countLongRunningRuns(db, workspace, checkedAt), 65);
  const final = await history();
  assert.deepEqual(final.runs.filter((r: { id: string }) => r.id !== terminalRace), uncertainBefore.runs.filter((r: { id: string }) => r.id !== terminalRace));
  assert.equal(final.runs.find((r: { id: string }) => r.id === terminalRace)?.status, "CANCELLED");
  for (const key of ["routines", "jobs", "steps", "events", "usage"]) assert.deepEqual(final[key], uncertainBefore[key]);
  assert.equal(final.usage, 0);
  console.log("PASS long-running observations are workspace-scoped and unwindowed; current/expired leases, old runs and explicit terminal competition remain untouched by the clock; no execution");
} finally {
  await pool.end().catch(() => {});
}
