import { sql } from "drizzle-orm";
import { jobs } from "../db/schema.ts";

/** A missing/expired RUNNING lease is ambiguous: report it, never turn it into work to retry. */
export const stalledJobPredicate = sql<boolean>`(${jobs.status} = 'RUNNING' AND (${jobs.leaseUntil} IS NULL OR ${jobs.leaseUntil} < now()))`;
export const pendingJobPredicate = sql<boolean>`(${jobs.status} IN ('QUEUED', 'RETRYING'))`;

/** Apply a workspace WHERE clause to the aggregate, not the recent activity list limit. */
export const queueStatusCounts = {
  pending: sql<number>`(count(*) FILTER (WHERE ${pendingJobPredicate}))::int`.as("pending"),
  stalled: sql<number>`(count(*) FILTER (WHERE ${stalledJobPredicate}))::int`.as("stalled"),
};
