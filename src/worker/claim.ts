import { sql } from "drizzle-orm";

/**
 * Claim one due queued/retrying job using the DB clock. An expired RUNNING row may have
 * performed an effect and is never reclaimed. Lock the job AND its active workspace: if
 * pause owns the workspace update lock, skip rather than consume an attempt; otherwise
 * pause waits for the atomic claim and already-claimed work may finish.
 */
export function claimJobSql(workerId: string, leaseMs: number) {
  return sql`
  UPDATE jobs SET
    status = 'RUNNING',
    attempts = jobs.attempts + 1,
    worker_id = ${workerId},
    lease_until = now() + make_interval(secs => ${leaseMs / 1000}),
    updated_at = now()
  WHERE jobs.id = (
    SELECT jobs.id FROM jobs
    JOIN workspaces ON workspaces.id = jobs.workspace_id AND workspaces.paused_at IS NULL
    WHERE jobs.status IN ('QUEUED', 'RETRYING')
      AND jobs.run_at <= now()
      AND (jobs.lease_until IS NULL OR jobs.lease_until < now())
    ORDER BY jobs.run_at ASC
    LIMIT 1
    FOR UPDATE OF jobs SKIP LOCKED
    FOR SHARE OF workspaces SKIP LOCKED
  )
  RETURNING jobs.*`;
}
