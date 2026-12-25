import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { approvals, events } from "../db/schema.ts";
import { argumentsHash } from "./policy.ts";
import { recordApprovalDecision } from "./approval-decision.ts";
import { ARGUMENTS_HASH_LENGTH, ARGUMENTS_HASH_PATTERN, MODEL_ACTION_APPROVAL_TARGET } from "./approval-hash-version.ts";

const workspace = "20000000-0000-4000-8000-000000000001";
const id = "20000000-0000-4000-8000-000000000002";
const agent = "20000000-0000-4000-8000-000000000003";
const title = "Fixture approval";
const detail = "Synthetic action description";
const hash = argumentsHash({ title, detail });
const dialect = new PgDialect();
type Fixture = { id: string; workspaceId: string; agentId: string; status: string; consumedAt: Date | null; title: string; detail: string; target: string; argumentsHash: string };
const row = (over: Partial<Fixture> = {}): Fixture => ({ id, workspaceId: workspace, agentId: agent, status: "PENDING", consumedAt: null, title, detail, target: MODEL_ACTION_APPROVAL_TARGET, argumentsHash: hash, ...over });

/** A transaction fixture with the real Drizzle predicates, not a claim of a live database test. */
function fixture(approval: Fixture | undefined, updateSucceeds = true) {
  const trace: string[] = [];
  let audit: Record<string, unknown> | undefined;
  let decisionUpdate: Record<string, unknown> | undefined;
  const tx = {
    select: () => ({ from: (table: unknown) => {
      assert.equal(table, approvals);
      return { where: (filter: SQL) => {
        const query = dialect.sqlToQuery(filter);
        assert.deepEqual(query.params, [id, workspace], "row lock targets one approval in the caller workspace");
        return { limit: (limit: number) => {
          assert.equal(limit, 1);
          return { for: (mode: string) => {
            assert.equal(mode, "update");
            trace.push("lock");
            return Promise.resolve(approval ? [approval] : []);
          } };
        } };
      } };
    } }),
    update: (table: unknown) => {
      assert.equal(table, approvals);
      return { set: (value: Record<string, unknown>) => {
        decisionUpdate = value;
        assert.equal(dialect.sqlToQuery(value.consumedAt as SQL).sql, "statement_timestamp()");
        return { where: (filter: SQL) => {
          trace.push("update");
          const query = dialect.sqlToQuery(filter);
          assert.deepEqual(query.params, [id, workspace, "PENDING", MODEL_ACTION_APPROVAL_TARGET, ARGUMENTS_HASH_PATTERN, ARGUMENTS_HASH_LENGTH, "Sample approval%"]);
          assert.match(query.sql, /"approvals"\."consumed_at" is null/);
          assert.match(query.sql, /"approvals"\."expires_at" > statement_timestamp\(\)/);
          assert.match(query.sql, /"approvals"\."arguments_hash" ~ \$5/);
          return { returning: () => Promise.resolve(updateSucceeds ? [{ id }] : []) };
        } };
      } };
    },
    insert: (table: unknown) => {
      assert.equal(table, events);
      return { values: (value: Record<string, unknown>) => { trace.push("audit"); audit = value; return Promise.resolve([]); } };
    },
  };
  const database = {
    transaction: async (body: (transaction: typeof tx) => Promise<unknown>) => {
      trace.push("begin");
      try { const outcome = await body(tx); trace.push("commit"); return outcome; }
      catch (error) { trace.push("rollback"); throw error; }
    },
  } as unknown as Parameters<typeof recordApprovalDecision>[0];
  return { database, trace, audit: () => audit, update: () => decisionUpdate };
}

test("the real decision boundary refuses weak/unverifiable bindings after lock and before write or audit", async () => {
  const invalid = [row({ argumentsHash: "a".repeat(64) }), row({ argumentsHash: "" }), row({ argumentsHash: "v3:" + "a".repeat(64) }), row({ argumentsHash: "v2:" + "a".repeat(64) }), row({ detail: "changed fixture detail" }), row({ title: "changed fixture title" }), row({ target: "unknown" })];
  for (const entry of invalid) {
    for (const decision of ["APPROVED", "REJECTED"] as const) {
      const db = fixture(entry);
      await assert.rejects(recordApprovalDecision(db.database, workspace, id, decision), /fresh request/);
      assert.deepEqual(db.trace, ["begin", "lock", "rollback"]);
      assert.equal(db.update(), undefined);
      assert.equal(db.audit(), undefined);
    }
  }
});

test("current exact binding is decided and audited in the same locked transaction", async () => {
  for (const decision of ["APPROVED", "REJECTED"] as const) {
    const db = fixture(row());
    await recordApprovalDecision(db.database, workspace, id, decision);
    assert.deepEqual(db.trace, ["begin", "lock", "update", "audit", "commit"]);
    assert.equal(db.update()?.status, decision);
    assert.deepEqual(db.audit(), { workspaceId: workspace, agentId: agent, type: `approval.${decision.toLowerCase()}`, detail: title });
  }
});

test("expiry/concurrent stale update and already decided/sample records cannot write evidence", async () => {
  const stale = fixture(row(), false);
  await assert.rejects(recordApprovalDecision(stale.database, workspace, id, "APPROVED"), /expired/);
  assert.deepEqual(stale.trace, ["begin", "lock", "update", "rollback"]);
  assert.equal(stale.audit(), undefined);
  for (const entry of [undefined, row({ status: "APPROVED" }), row({ status: "REJECTED" }), row({ consumedAt: new Date() }), row({ detail: "Sample approval fixture" })]) {
    const db = fixture(entry);
    await assert.rejects(recordApprovalDecision(db.database, workspace, id, "APPROVED"));
    assert.deepEqual(db.trace, ["begin", "lock", "rollback"]);
    assert.equal(db.audit(), undefined);
  }
});
