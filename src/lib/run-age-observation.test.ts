import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
import { countLongRunningRuns, longRunningRunPredicateAt, LONG_RUNNING_RUN_MINUTES } from "./run-age-observation.ts";

const checkedAt = new Date("2026-01-01T00:15:00.000Z");
test("old running observation uses the exact 15 minute inclusive cutoff and no terminal write", () => {
  assert.equal(LONG_RUNNING_RUN_MINUTES, 15);
  const query = new PgDialect().sqlToQuery(longRunningRunPredicateAt(checkedAt));
  assert.match(query.sql, /"runs"\."status" = \$1 AND "runs"\."started_at" <= \$2/);
  assert.deepEqual(query.params, ["RUNNING", "2026-01-01T00:00:00.000Z"]);
  assert.doesNotMatch(query.sql, /update|insert|delete|FAILED|cancel|lease/i);
});

test("long-running count is an unwindowed workspace-scoped read, not inferred from queue or run page", async () => {
  let checked = 0;
  const database = drizzle(async (query, params) => {
    checked++;
    assert.match(query, /^select count\(\*\)::int from "runs" where/);
    assert.match(query, /"runs"\."workspace_id" = \$1/);
    assert.doesNotMatch(query, /limit|join|update|insert|delete/i);
    assert.deepEqual(params, ["fixture-workspace", "RUNNING", "2026-01-01T00:00:00.000Z"]);
    return { rows: [[73]] };
  });
  assert.equal(await countLongRunningRuns(database, "fixture-workspace", checkedAt), 73);
  assert.equal(checked, 1);
});
