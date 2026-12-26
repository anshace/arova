/** Atomic admission and a non-authoritative observation for queued run attempts. */
import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { jobs, runQueueAttempts } from "../db/schema.ts";
export type RunQueueClaim = {
  jobId: string; workspaceId: string; workerId: string; attempt: number;
  kind: "routine" | "manual_run" | "trigger_brief" | "eval_suite";
};
type Database = Pick<NodePgDatabase, "insert" | "select" | "update" | "transaction">;
type Insert = Pick<NodePgDatabase, "insert" | "select" | "update">;

/** No model, tool or delivery calls belong in the callback. An idempotent duplicate returns
 * an empty insert and can never acquire its later caller's identity. Inline runs stay unlinked. */
export async function withRunAttempt<T extends {id:string}>(
  database: Database, workspaceId: string, claim: RunQueueClaim | undefined,
  create: (tx: Insert) => Promise<T[]>,
): Promise<T[]> {
  if (!claim) return create(database);
  if (claim.workspaceId !== workspaceId) throw new Error("The queued run claim is unavailable.");
  return database.transaction(async tx => {
    const [job] = await tx.select({id:jobs.id}).from(jobs).where(and(
      eq(jobs.id,claim.jobId),eq(jobs.workspaceId,workspaceId),eq(jobs.kind,claim.kind),
      eq(jobs.status,"RUNNING"),eq(jobs.workerId,claim.workerId),eq(jobs.attempts,claim.attempt),
      sql`${jobs.leaseUntil} > clock_timestamp()`,
    )).limit(1).for("update");
    if (!job) throw new Error("The queued run claim is unavailable.");
    // Recheck after acquiring the lock, not only against the pre-lock row snapshot.
    const [live] = await tx.select({valid:sql<boolean>`${jobs.leaseUntil} > clock_timestamp()`}).from(jobs)
      .where(and(eq(jobs.id,claim.jobId),eq(jobs.workspaceId,workspaceId))).limit(1);
    if (live?.valid !== true) throw new Error("The queued run claim expired before admission.");
    const records = await create(tx);
    if (records.length > 1) throw new Error("A single queued run was expected.");
    if (records.length === 1) {
      const [linked] = await tx.insert(runQueueAttempts).values({workspaceId,runId:records[0].id,jobId:claim.jobId,
        workerId:claim.workerId,attempt:claim.attempt}).returning({id:runQueueAttempts.runId});
      if (!linked) throw new Error("Queued run admission was not acknowledged.");
    }
    return records;
  });
}

export type RunOwnerObservation = "unlinked" | "lease-recorded" | "unconfirmed";
/** This field reveals no executor/job identifier. A recorded lease does not prove activity. */
export function observedRunOwner() {
  // Explicit aliases matter: the surrounding Drizzle single-table projection otherwise
  // removes column qualification inside raw SQL, making nested workspace columns ambiguous.
  return sql<RunOwnerObservation>`coalesce((
    select case when j.status='RUNNING' and j.worker_id=a.worker_id and j.attempts=a.attempt
      and j.lease_until>statement_timestamp() then 'lease-recorded' else 'unconfirmed' end
    from public.run_queue_attempts a left join public.jobs j on j.id=a.job_id and j.workspace_id=a.workspace_id
    where a.run_id="runs"."id" and a.workspace_id="runs"."workspace_id"
  ),'unlinked')`;
}
