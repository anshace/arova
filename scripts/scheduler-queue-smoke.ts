/** Run the real scheduler in the isolated hosted recovery clone only; no consumer or provider. */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const runId = process.env.GITHUB_RUN_ID ?? "";
const attempt = process.env.GITHUB_RUN_ATTEMPT ?? "";
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    process.env.RUNNER_OS !== "Linux" || !/^\d+$/.test(runId) || !/^\d+$/.test(attempt) ||
    process.env.AROVA_SMOKE_PROJECT !== "arova-smoke-" + runId + "-" + attempt + "-restore" ||
    process.env.SCHEDULER_WORKER !== "off" ||
    process.env.DATABASE_URL !== "postgresql://arova:arova_smoke_fixture@db:5432/arova_scheduler_queue_fixture") {
  throw new Error("Only run this check in the disposable hosted scheduler queue fixture.");
}
const { pool } = await import("../src/db/index.ts");
const { tickWorkspaceOnLoad } = await import("../src/lib/routine-runner.ts");
const { enqueueJob } = await import("../src/lib/work-queue.ts");
const { occurrenceKey } = await import("../src/lib/jobs.ts");

const id = (n: number) => "ec000000-0000-4000-8000-" + String(n).padStart(12, "0");
const specs = {
  routine: { table: "routines", due: "next_run_at", payloadKey: "routineId" },
  watch_check: { table: "watches", due: "next_check_at", payloadKey: "watchId" },
  digest: { table: "digests", due: "next_send_at", payloadKey: "digestId" },
  eval_suite: { table: "eval_suites", due: "next_run_at", payloadKey: "suiteId" },
} as const;
type Kind = keyof typeof specs;

async function seed(kind: Kind, n: number) {
  const workspace = id(n), agent = id(n + 1), subject = id(n + 2);
  const dueAt = new Date(Date.now() - 5 * 60_000);
  await pool.query("INSERT INTO public.workspaces(id,name,timezone) VALUES ($1,'Synthetic queue scheduler fixture','UTC')", [workspace]);
  // A synthetic paused/local seat is safe even if the route falls back to inline by mistake.
  await pool.query("INSERT INTO public.agents(id,workspace_id,name,role,provider,status) VALUES ($1,$2,'Fixture seat','fixture','local','PAUSED')", [agent, workspace]);
  if (kind === "routine") await pool.query("INSERT INTO public.routines(id,workspace_id,agent_id,name,description,schedule,timezone,enabled,next_run_at) VALUES ($1,$2,$3,'Due routine','Synthetic fixture','Every hour','UTC',true,$4)", [subject, workspace, agent, dueAt]);
  else if (kind === "watch_check") await pool.query("INSERT INTO public.watches(id,workspace_id,title,url,cadence,enabled,next_check_at) VALUES ($1,$2,'Due watch','https://example.invalid','Every hour',true,$3)", [subject, workspace, dueAt]);
  else if (kind === "digest") await pool.query("INSERT INTO public.digests(id,workspace_id,cadence,enabled,next_send_at) VALUES ($1,$2,'Every hour',true,$3)", [subject, workspace, dueAt]);
  else await pool.query("INSERT INTO public.eval_suites(id,workspace_id,agent_id,name,cadence,next_run_at) VALUES ($1,$2,$3,'Due eval','Every hour',$4)", [subject, workspace, agent, dueAt]);
  return { kind, workspace, subject, dueAt };
}
type Fixture = Awaited<ReturnType<typeof seed>>;

async function snapshot(f: Fixture) {
  const { table } = specs[f.kind]; // fixed allowlisted table, never from input
  const result = await pool.query(`
    SELECT (SELECT to_jsonb(s) FROM public.${table} s WHERE id=$1::uuid AND workspace_id=$2::uuid) AS schedule,
      (SELECT jsonb_agg(to_jsonb(j) ORDER BY j.id) FROM public.jobs j WHERE workspace_id=$2::uuid) AS jobs
  `, [f.subject, f.workspace]);
  return result.rows[0];
}
async function assertClaimedOnce(f: Fixture) {
  const { table, due, payloadKey } = specs[f.kind];
  const result = await pool.query(`
    SELECT EXISTS(SELECT 1 FROM public.${table} WHERE id=$1::uuid AND workspace_id=$2::uuid AND ${due}>now())
      AND (SELECT count(*) FROM public.jobs WHERE workspace_id=$2::uuid)=1
      AND EXISTS(SELECT 1 FROM public.jobs WHERE workspace_id=$2::uuid AND subject_id=$1::uuid AND kind=$3
        AND payload->>($4::text)=($1::uuid)::text AND idempotency_key=$5 AND status='QUEUED' AND attempts=0
        AND worker_id IS NULL AND lease_until IS NULL) AS ok
  `, [f.subject, f.workspace, f.kind, payloadKey, occurrenceKey(f.kind, f.subject, f.dueAt)]);
  assert.equal(result.rows[0]?.ok, true, `${f.kind}: advance and exact occurrence once`);
  if (f.kind === "routine") {
    assert.equal((await pool.query("SELECT last_status FROM public.routines WHERE id=$1", [f.subject])).rows[0]?.last_status, "QUEUED");
  }
}

async function waitForLock(queryPattern: string) {
  for (let i = 0; i < 80; i++) {
    const result = await pool.query(`
      SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
        AND wait_event_type='Lock' AND lower(query) LIKE $1) AS waiting
    `, [queryPattern]);
    if (result.rows[0]?.waiting) return true;
    await delay(75);
  }
  return false;
}

try {
  const fixture = await pool.query(`
    SELECT current_database()='arova_scheduler_queue_fixture'
      AND (SELECT count(*) FROM public.workspaces)=1
      AND EXISTS(SELECT 1 FROM public.workspaces WHERE id='ca000000-0000-4000-8000-000000000001' AND paused_at IS NOT NULL)
      AND (SELECT count(*) FROM public.jobs)=0 AND (SELECT count(*) FROM public.routines)=0
      AND (SELECT count(*) FROM public.watches)=0 AND (SELECT count(*) FROM public.digests)=0
      AND (SELECT count(*) FROM public.eval_suites)=0 AND (SELECT count(*) FROM public.runs)=0
      AND (SELECT count(*) FROM public.worker_heartbeats)=0 AND (SELECT count(*) FROM public.model_usage)=0
      AND (SELECT count(*) FROM public.credentials)=0 AND (SELECT count(*) FROM public.channels)=0 AS safe
  `);
  assert.equal(fixture.rows[0]?.safe, true, "expected only the paused isolated recovery clone");
  // A synthetic live heartbeat selects the durable routine queue branch without starting a worker.
  await pool.query("INSERT INTO public.worker_heartbeats(id,pid,last_seen_at) VALUES ('fixture-scheduler-queue-heartbeat',0,now())");

  for (const [index, kind] of (Object.keys(specs) as Kind[]).entries()) {
    const f = await seed(kind, 10 + 10 * index);
    const before = await snapshot(f);
    // This constraint can only be installed in the guarded synthetic clone; the exact fixed
    // fixture UUID cannot be confused with a live job. It rejects the late enqueue, not claim.
    await pool.query(`ALTER TABLE public.jobs ADD CONSTRAINT scheduler_queue_fixture_refusal CHECK (subject_id <> '${f.subject}'::uuid)`);
    try {
      await assert.rejects(tickWorkspaceOnLoad(f.workspace), error => {
        const failure = error as { cause?: { code?: string; constraint?: string } };
        assert.equal(failure.cause?.code, "23514", "late enqueue must hit the synthetic CHECK constraint");
        assert.equal(failure.cause?.constraint, "scheduler_queue_fixture_refusal");
        return true;
      });
      assert.deepEqual(await snapshot(f), before, `${kind}: late INSERT failure rolls back schedule claim and job`);
    } finally {
      await pool.query("ALTER TABLE public.jobs DROP CONSTRAINT scheduler_queue_fixture_refusal");
    }
    assert.deepEqual(await Promise.all([tickWorkspaceOnLoad(f.workspace), tickWorkspaceOnLoad(f.workspace)]), [true, true]);
    await assertClaimedOnce(f);
    const claimed = await snapshot(f);
    assert.equal(await tickWorkspaceOnLoad(f.workspace), true);
    assert.deepEqual(await snapshot(f), claimed, `${kind}: repeated tick leaves exactly the same occurrence`);
  }

  // Existing occurrence key from an older delivery is sufficient to advance once without
  // fabricating another job. This uses the public enqueue API's unchanged default executor.
  const duplicate = await seed("eval_suite", 60);
  const existing = await enqueueJob({
    workspaceId: duplicate.workspace, kind: duplicate.kind, subjectId: duplicate.subject,
    payload: { suiteId: duplicate.subject }, idempotencyKey: occurrenceKey(duplicate.kind, duplicate.subject, duplicate.dueAt),
    createdBy: "tick",
  });
  assert.ok(existing.id && !existing.deduplicated);
  assert.equal(await tickWorkspaceOnLoad(duplicate.workspace), true);
  await assertClaimedOnce(duplicate);
  assert.equal((await snapshot(duplicate)).jobs[0]?.id, existing.id);

  // Pause wins first: the actual FOR SHARE predicate waits and rechecks the paused row.
  const paused = await seed("watch_check", 70);
  const pausedBefore = await snapshot(paused);
  const pauseClient = await pool.connect();
  let pausedTick: Promise<boolean> | undefined;
  let pauseObserved = false;
  try {
    await pauseClient.query("BEGIN");
    await pauseClient.query("UPDATE public.workspaces SET paused_at=now() WHERE id=$1", [paused.workspace]);
    pausedTick = tickWorkspaceOnLoad(paused.workspace);
    pauseObserved = await waitForLock("%for share%");
    await pauseClient.query("COMMIT");
  } catch (error) {
    await pauseClient.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { pauseClient.release(); }
  assert.ok(pausedTick);
  assert.equal(await pausedTick, true);
  assert.equal(pauseObserved, true, "queue claim waited on the workspace pause lock");
  assert.deepEqual(await snapshot(paused), pausedBefore, "pause committed before claim, schedule and job unchanged");

  // Claim wins first: block the late INSERT with a SHARE table lock. The transaction
  // must keep its workspace SHARE lock and hide the schedule advance until enqueue commits.
  const race = await seed("digest", 80);
  const raceBefore = await snapshot(race);
  const insertBlocker = await pool.connect();
  let admittedTick: Promise<boolean> | undefined;
  let pendingPause: Promise<unknown> | undefined;
  let insertObserved = false, pauseWaited = false;
  try {
    await insertBlocker.query("BEGIN");
    await insertBlocker.query("LOCK TABLE public.jobs IN SHARE MODE");
    admittedTick = tickWorkspaceOnLoad(race.workspace);
    insertObserved = await waitForLock("%insert into%jobs%");
    assert.equal(insertObserved, true, "actual queue insertion waited inside schedule claim");
    assert.deepEqual(await snapshot(race), raceBefore, "uncommitted schedule advance is not visible while enqueue is blocked");
    pendingPause = pool.query("UPDATE public.workspaces SET paused_at=now() WHERE id=$1", [race.workspace]);
    pauseWaited = await waitForLock("%update public.workspaces set paused_at%");
    await insertBlocker.query("COMMIT");
  } catch (error) {
    await insertBlocker.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { insertBlocker.release(); }
  assert.ok(admittedTick);
  assert.ok(pendingPause);
  assert.equal(await admittedTick, true);
  await pendingPause;
  assert.equal(pauseWaited, true, "pause waited on claim until job insertion committed");
  await assertClaimedOnce(race);
  assert.equal((await pool.query("SELECT paused_at IS NOT NULL AS paused FROM public.workspaces WHERE id=$1", [race.workspace])).rows[0]?.paused, true);

  const safe = await pool.query(`
    SELECT (SELECT count(*) FROM public.jobs)=6 AND (SELECT count(*) FROM public.jobs WHERE status='QUEUED' AND attempts=0)=6
      AND (SELECT count(*) FROM public.runs)=0 AND (SELECT count(*) FROM public.model_usage)=0
      AND (SELECT count(*) FROM public.external_effects)=0
      AND (SELECT count(*) FROM public.worker_heartbeats WHERE id='fixture-scheduler-queue-heartbeat')=1 AS safe
  `);
  assert.equal(safe.rows[0]?.safe, true);
  console.log("PASS all four queued schedules roll back on enqueue refusal, duplicate/competing ticks produce one occurrence, pause serializes with entire claim; no execution");
} finally {
  await pool.end().catch(() => {});
}
