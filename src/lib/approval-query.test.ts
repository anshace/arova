import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { actionableApprovalAt, realActionableApprovalAt, realApprovalDecisionHistory } from "./approval-query.ts";
import { denialBreaker, type ApprovalOutcome } from "./channel.ts";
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

test("refusal history filters genuine terminal decisions for the exact workspace and seat", () => {
  const agent = "20000000-0000-4000-8000-000000000002";
  const history = realApprovalDecisionHistory(workspace, agent);
  const query = dialect.sqlToQuery(history.filter);
  assert.match(query.sql, /"approvals"\."workspace_id" = \$1/);
  assert.match(query.sql, /"approvals"\."agent_id" = \$2/);
  assert.match(query.sql, /"approvals"\."status" in \(\$3, \$4\)/);
  assert.match(query.sql, /"approvals"\."detail" not like \$5/);
  assert.deepEqual(query.params, [workspace, agent, "APPROVED", "REJECTED", "Sample approval%"]);
});

test("refusal history sorts actual decision times first, with unknown legacy times last and deterministic ties", () => {
  const history = realApprovalDecisionHistory(workspace, "20000000-0000-4000-8000-000000000002");
  const order = dialect.sqlToQuery(sql.join(history.order, sql.raw(", ")));
  assert.equal(order.sql, '"approvals"."consumed_at" desc nulls last, "approvals"."created_at" desc, "approvals"."id" desc');
  assert.deepEqual(order.params, []);
});

test("approving a newer-created card then declining three older cards reaches the genuine refusal streak", () => {
  const cards: { id: string; status: ApprovalOutcome; created: number; consumed: number | null }[] = [
    { id: "d", status: "APPROVED", created: 4, consumed: 10 },
    { id: "a", status: "REJECTED", created: 1, consumed: 11 },
    { id: "b", status: "REJECTED", created: 2, consumed: 12 },
    { id: "c", status: "REJECTED", created: 3, consumed: 13 },
  ];
  const creationOrder = [...cards].sort((a, b) => b.created - a.created);
  assert.equal(denialBreaker(creationOrder.map(c => c.status)).tripped, false, "the old request chronology masked the refusal streak");
  // Model the actual SQL ordering verified above, including an old decision with unknown time.
  const history = [...cards, { id: "legacy", status: "APPROVED" as const, created: 999, consumed: null }]
    .sort((a, b) => a.consumed === null && b.consumed !== null ? 1 : a.consumed !== null && b.consumed === null ? -1 :
      (b.consumed ?? 0) - (a.consumed ?? 0) || b.created - a.created || b.id.localeCompare(a.id));
  assert.deepEqual(history.map(c => c.id), ["c", "b", "a", "d", "legacy"]);
  const actual = denialBreaker(history.map(c => c.status));
  assert.equal(actual.tripped, true);
  assert.equal(actual.consecutive, 3);
});
