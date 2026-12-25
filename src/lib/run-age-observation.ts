/** Age is an inspection signal, not a terminal outcome or proof of executor liveness. */
import { and, eq, lte, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { runs } from "../db/schema.ts";

export const LONG_RUNNING_RUN_MINUTES = 15;

/** Use one caller-supplied database-clock snapshot for both row flags and unwindowed counts. */
export function longRunningRunPredicateAt(now: Date) {
  const cutoff = new Date(now.getTime() - LONG_RUNNING_RUN_MINUTES * 60_000);
  return sql<boolean>`(${eq(runs.status, "RUNNING")} AND ${lte(runs.startedAt, cutoff)})`;
}

export async function countLongRunningRuns(database: Pick<NodePgDatabase, "select">, workspaceId: string, now: Date): Promise<number> {
  const [row] = await database.select({ count: sql<number>`count(*)::int` }).from(runs)
    .where(and(eq(runs.workspaceId, workspaceId), longRunningRunPredicateAt(now)));
  return Number(row?.count ?? 0);
}
