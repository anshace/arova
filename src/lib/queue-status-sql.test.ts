import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { jobs, workerHeartbeats } from "../db/schema.ts";
import { queueStatusCounts, stalledJobPredicate } from "./queue-status-sql.ts";

const db = drizzle.mock();
const workspaceId = "a0000000-0000-4000-8000-000000000001";
test("queue status aggregate is workspace-scoped, not limited to recent jobs, and reports only missing/expired RUNNING leases", () => {
  const query = db.select(queueStatusCounts).from(jobs).where(eq(jobs.workspaceId, workspaceId)).toSQL();
  assert.deepEqual(query.params, [workspaceId]);
  assert.match(query.sql, /"jobs"\."workspace_id" = \$1/);
  assert.match(query.sql, /"jobs"\."status" IN \('QUEUED', 'RETRYING'\)/);
  assert.match(query.sql, /"jobs"\."status" = 'RUNNING' AND \("jobs"\."lease_until" IS NULL OR "jobs"\."lease_until" < now\(\)\)/);
  assert.doesNotMatch(query.sql, /\blimit\b|\bupdate\b|\bdelete\b/i);
  const rows = db.select({ id: jobs.id, status: jobs.status, stalled: stalledJobPredicate.as("stalled") }).from(jobs).where(eq(jobs.workspaceId, workspaceId)).toSQL();
  assert.deepEqual(rows.params, [workspaceId]);
  assert.match(rows.sql, /(?:"jobs"\.)?"status" = 'RUNNING'/);
});

test("retiring a presence row is fenced by one worker ID, not job or workspace records", () => {
  const id = "worker-fixture";
  const query = db.delete(workerHeartbeats).where(eq(workerHeartbeats.id, id)).toSQL();
  assert.equal(query.sql, 'delete from "worker_heartbeats" where "worker_heartbeats"."id" = $1');
  assert.deepEqual(query.params, [id]);
});
