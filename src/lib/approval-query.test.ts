import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import { actionableApprovalAt, realActionableApprovalAt } from "./approval-query.ts";
import { ARGUMENTS_HASH_LENGTH, ARGUMENTS_HASH_PATTERN, MODEL_ACTION_APPROVAL_TARGET } from "./approval-hash-version.ts";

const dialect = new PgDialect();
const workspace = "20000000-0000-4000-8000-000000000001";

test("approval query requires the exact workspace, pending, unconsumed, and strictly future expiry (not >=)", () => {
  const query = dialect.sqlToQuery(actionableApprovalAt(workspace));
  assert.match(query.sql, /"approvals"\."workspace_id" = \$1/);
  assert.match(query.sql, /"approvals"\."status" = \$2/);
  assert.match(query.sql, /"approvals"\."consumed_at" is null/);
  assert.match(query.sql, /"approvals"\."expires_at" > statement_timestamp\(\)/);
  assert.match(query.sql, /"approvals"\."target" = \$3/);
  assert.match(query.sql, /"approvals"\."arguments_hash" ~ \$4/);
  assert.match(query.sql, /length\("approvals"\."arguments_hash"\) = \$5/);
  assert.deepEqual(query.params, [workspace, "PENDING", MODEL_ACTION_APPROVAL_TARGET, ARGUMENTS_HASH_PATTERN, ARGUMENTS_HASH_LENGTH]);
});

test("real actionable requests exclude seeded samples and support a fixed DB-clock snapshot", () => {
  const now = new Date("2026-12-25T13:00:00Z");
  const query = dialect.sqlToQuery(realActionableApprovalAt(workspace, now));
  assert.match(query.sql, /"approvals"\."expires_at" > \$3/);
  assert.match(query.sql, /"approvals"\."detail" not like \$7/);
  assert.deepEqual(query.params, [workspace, "PENDING", now.toISOString(), MODEL_ACTION_APPROVAL_TARGET, ARGUMENTS_HASH_PATTERN, ARGUMENTS_HASH_LENGTH, "Sample approval%"]);
});
