/** Real PostgreSQL row-lock ordering, no consumer, provider or delivery, hosted synthetic clone only. */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const runId = process.env.GITHUB_RUN_ID ?? "";
const attempt = process.env.GITHUB_RUN_ATTEMPT ?? "";
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    process.env.RUNNER_OS !== "Linux" || !/^\d+$/.test(runId) || !/^\d+$/.test(attempt) ||
    process.env.AROVA_SMOKE_PROJECT !== "arova-smoke-" + runId + "-" + attempt + "-restore" ||
    process.env.SCHEDULER_WORKER !== "off" ||
    process.env.DATABASE_URL !== "postgresql://arova:arova_smoke_fixture@db:5432/arova_queue_pause_fixture") {
  throw new Error("Only run this check in the disposable hosted queue pause fixture.");
}
const { db, pool } = await import("../../src/db/index.ts");
const { claimJobSql } = await import("../../src/worker/claim.ts");
const dialect = new PgDialect();
const id = (n: number) => "ee000000-0000-4000-8000-" + String(n).padStart(12, "0");
const pausedWorkspace = id(1), firstWorkspace = id(2), secondWorkspace = id(3);
const pausedJob = id(4), firstJob = id(5), secondJob = id(6), expiredJob = id(7);
const firstWorker = "synthetic-claim-worker-1", secondWorker = "synthetic-claim-worker-2";

async function claim(worker: string) {
  return db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL statement_timeout='5000ms'`);
    return (await tx.execute(claimJobSql(worker, 60_000))).rows;
  });
}
async function jobState(jobId: string) {
  const result = await pool.query("SELECT to_jsonb(j) AS job FROM public.jobs j WHERE id=$1", [jobId]);
  return result.rows[0]?.job;
}
async function waitForPauseLock() {
  for (let i = 0; i < 80; i++) {
    const result = await pool.query(`
      SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND lower(query) LIKE '%update public.workspaces set paused_at%') AS waiting
    `);
    if (result.rows[0]?.waiting) return true;
    await delay(75);
  }
  return false;
}
async function assertClaim(jobId: string, worker: string) {
  const result = await pool.query(`
    SELECT status='RUNNING' AND attempts=1 AND worker_id=$2 AND lease_until>now()
      AND lease_until<=now()+interval '60 seconds' AS claimed
    FROM public.jobs WHERE id=$1
  `, [jobId, worker]);
  assert.equal(result.rows[0]?.claimed, true, "exact owner, attempt and DB-clock lease on the claimed job");
}

try {
  const fixture = await pool.query(`
    SELECT current_database()='arova_queue_pause_fixture'
      AND (SELECT count(*) FROM public.workspaces)=1
      AND EXISTS(SELECT 1 FROM public.workspaces WHERE id='ca000000-0000-4000-8000-000000000001' AND paused_at IS NOT NULL)
      AND (SELECT count(*) FROM public.jobs)=0 AND (SELECT count(*) FROM public.worker_heartbeats)=0
      AND (SELECT count(*) FROM public.runs)=0 AND (SELECT count(*) FROM public.model_usage)=0
      AND (SELECT count(*) FROM public.credentials)=0 AND (SELECT count(*) FROM public.channels)=0 AS safe
  `);
  assert.equal(fixture.rows[0]?.safe, true, "expected only the paused disposable recovery clone");
  await pool.query("INSERT INTO public.workspaces(id,name) VALUES ($1,'Synthetic pause first')", [pausedWorkspace]);
  await pool.query("INSERT INTO public.jobs(id,workspace_id,kind,run_at) VALUES ($1,$2,'queue_pause_fixture_no_action',now()-interval '1 minute')", [pausedJob, pausedWorkspace]);
  const pausedBefore = await jobState(pausedJob);

  // Pause wins: worker's SELECT initially sees the old active committed value, but the
  // workspace row is locked for update. Actual claim SQL must return immediately with no job.
  const pause = await pool.connect();
  try {
    await pause.query("BEGIN");
    await pause.query("UPDATE public.workspaces SET paused_at=now() WHERE id=$1", [pausedWorkspace]);
    assert.deepEqual(await claim(firstWorker), [], "in-progress pause cannot consume a job attempt");
    assert.deepEqual(await jobState(pausedJob), pausedBefore);
    await pause.query("COMMIT");
  } catch (error) {
    await pause.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { pause.release(); }
  assert.deepEqual(await claim(firstWorker), [], "committed pause prevents claim");
  assert.deepEqual(await jobState(pausedJob), pausedBefore);

  // Claim wins: hold its transaction open after the exact UPDATE. An independent pause
  // must wait until claim commit; an independent worker can SKIP LOCKED to another job.
  await pool.query("INSERT INTO public.workspaces(id,name) VALUES ($1,'Synthetic claim first'),($2,'Synthetic other worker')", [firstWorkspace, secondWorkspace]);
  await pool.query(`
    INSERT INTO public.jobs(id,workspace_id,kind,run_at) VALUES
      ($1,$3,'queue_pause_fixture_no_action',now()-interval '2 minutes'),
      ($2,$4,'queue_pause_fixture_no_action',now()-interval '1 minute')
  `, [firstJob, secondJob, firstWorkspace, secondWorkspace]);
  await pool.query(`
    INSERT INTO public.jobs(id,workspace_id,kind,status,attempts,worker_id,lease_until,run_at)
    VALUES ($1,$2,'queue_pause_fixture_no_action','RUNNING',1,'synthetic-previous-worker',now()-interval '10 minutes',now()-interval '1 hour')
  `, [expiredJob, secondWorkspace]);
  const firstBefore = await jobState(firstJob), expiredBefore = await jobState(expiredJob);
  const holder = await pool.connect();
  let pendingPause: Promise<unknown> | undefined;
  try {
    await holder.query("BEGIN");
    await holder.query("SET LOCAL statement_timeout='5000ms'");
    const q = dialect.sqlToQuery(claimJobSql(firstWorker, 60_000));
    const claimed = await holder.query(q.sql, q.params);
    assert.deepEqual(claimed.rows.map(r => r.id), [firstJob]);
    pendingPause = pool.query("UPDATE public.workspaces SET paused_at=now() WHERE id=$1", [firstWorkspace]);
    assert.equal(await waitForPauseLock(), true, "pause waits on workspace SHARE lock during claim");
    assert.deepEqual(await jobState(firstJob), firstBefore, "claim is not externally visible before commit");
    assert.deepEqual((await claim(secondWorker)).map(r => r.id), [secondJob], "competing worker skips locked job and claims a different one");
    await holder.query("COMMIT");
  } catch (error) {
    await holder.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    holder.release();
    if (pendingPause) await pendingPause;
  }
  assert.ok(pendingPause);
  await assertClaim(firstJob, firstWorker);
  await assertClaim(secondJob, secondWorker);
  assert.equal((await pool.query("SELECT paused_at IS NOT NULL AS paused FROM public.workspaces WHERE id=$1", [firstWorkspace])).rows[0]?.paused, true);
  assert.deepEqual(await claim(firstWorker), [], "no paused or expired RUNNING job is reclaimed");
  assert.deepEqual(await jobState(expiredJob), expiredBefore);
  assert.deepEqual(await jobState(pausedJob), pausedBefore);
  const safe = await pool.query(`
    SELECT (SELECT count(*) FROM public.jobs)=4
      AND (SELECT count(*) FROM public.runs)=0 AND (SELECT count(*) FROM public.worker_heartbeats)=0
      AND (SELECT count(*) FROM public.model_usage)=0 AND (SELECT count(*) FROM public.external_effects)=0 AS safe
  `);
  assert.equal(safe.rows[0]?.safe, true);
  console.log("PASS queue consumer pause/claim ordering: pause-first skipped without attempt, claim-first serialized pause, competing job skipped lock, expired RUNNING untouched; no execution");
} finally {
  await pool.end().catch(() => {});
}
