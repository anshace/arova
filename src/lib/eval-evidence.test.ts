import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { evalResults, events, runs } from "../db/schema.ts";
import { EvalEvidencePersistenceError, persistEvalEvidence, type EvalEvidenceDatabase, type EvalEvidenceInput } from "./eval-evidence.ts";

type Row = Record<string, unknown>;
type State = { run: Row; results: Row[]; audit: Row[] };
type Failure = "result" | "audit" | "commit";
const input: EvalEvidenceInput = {
  workspaceId: "fixture-workspace", agentId: "fixture-agent", taskId: "fixture-task", runId: "fixture-run", taskName: "Fixture task",
  status: "PASS", summary: "answer matched", detail: "fixture answer matched", durationMs: 120, completedAt: new Date(150),
};

/** Faithful transaction fake exercising the production Drizzle query shape and rollback boundary. */
function fixture(status = "RUNNING", failure?: Failure) {
  let state: State = { run: { id: input.runId, workspaceId: input.workspaceId, agentId: input.agentId, status }, results: [], audit: [] };
  const operations: string[] = [];
  const dialect = new PgDialect();
  const database = {
    async transaction<T>(work: (tx: unknown) => Promise<T>) {
      const draft = structuredClone(state);
      const tx = {
        update(table: unknown) {
          assert.equal(table, runs);
          return { set(values: Row) { return { where(predicate: SQL) {
            const { params } = dialect.sqlToQuery(predicate);
            assert.equal(params.length, 4);
            assert.equal(params[3], "RUNNING");
            return { async returning() {
              operations.push("guarded update");
              if (draft.run.id !== params[0] || draft.run.workspaceId !== params[1] || draft.run.agentId !== params[2] || draft.run.status !== params[3]) return [];
              Object.assign(draft.run, values);
              return [{ id: draft.run.id }];
            } };
          } }; } };
        },
        insert(table: unknown) {
          if (table === evalResults) return { values(values: Row) { return { async returning() {
            operations.push("result insert");
            if (failure === "result") throw new Error("PRIVATE_RESULT_ERROR");
            const row: Row = { ...values, id: "fixture-result" };
            draft.results.push(row);
            return [{ id: row.id, status: row.status, score: row.score, detail: row.detail, durationMs: row.durationMs }];
          } }; } };
          assert.equal(table, events);
          return { async values(values: Row) {
            operations.push("audit insert");
            if (failure === "audit") throw new Error("PRIVATE_AUDIT_ERROR");
            draft.audit.push(values);
          } };
        },
      };
      const result = await work(tx);
      if (failure === "commit") throw new Error("PRIVATE_COMMIT_ACK_ERROR");
      state = draft;
      return result;
    },
  } as unknown as EvalEvidenceDatabase;
  return { database, state: () => state, operations, recover: () => { failure = undefined; } };
}

test("terminal eval verdict, result and audit commit together with consistent status", async () => {
  for (const status of ["PASS", "FAIL", "SKIPPED", "ERROR"] as const) {
    const f = fixture();
    const result = await persistEvalEvidence(f.database, { ...input, status });
    assert.equal(result.kind, "recorded");
    if (result.kind !== "recorded") throw Error("missing evidence");
    assert.deepEqual(result.row, { id: "fixture-result", status, score: status === "PASS" ? 1 : 0, detail: input.detail, durationMs: 120 });
    const state = f.state();
    assert.equal(state.run.status, status === "PASS" ? "COMPLETED" : "FAILED");
    assert.deepEqual(f.operations, ["guarded update", "result insert", "audit insert"]);
    assert.equal(state.results[0].runId, input.runId);
    assert.equal(state.audit[0].type, status === "SKIPPED" ? "eval.skipped" : status === "ERROR" ? "eval.errored" : "eval.ran");
  }
});

test("cancelled, competing terminal or wrong-workspace/seat run receives no new result or audit", async () => {
  for (const terminal of ["CANCELLED", "COMPLETED", "FAILED"]) {
    const f = fixture(terminal);
    assert.deepEqual(await persistEvalEvidence(f.database, input), { kind: "not-running" });
    assert.equal(f.state().run.status, terminal);
    assert.equal(f.state().results.length, 0);
    assert.equal(f.state().audit.length, 0);
    assert.deepEqual(f.operations, ["guarded update"]);
  }
  for (const patch of [{ workspaceId: "foreign" }, { agentId: "foreign" }, { runId: "foreign" }]) {
    const f = fixture();
    assert.deepEqual(await persistEvalEvidence(f.database, { ...input, ...patch }), { kind: "not-running" });
    assert.equal(f.state().run.status, "RUNNING");
    assert.equal(f.state().results.length, 0);
  }
});

test("result, audit and transaction errors roll back and do not masquerade as cancellation", async () => {
  for (const failure of ["result", "audit", "commit"] as const) {
    const f = fixture("RUNNING", failure);
    await assert.rejects(persistEvalEvidence(f.database, input), e => {
      assert.ok(e instanceof EvalEvidencePersistenceError);
      assert.doesNotMatch(e.message, /PRIVATE_|cancelled|scored PASS/);
      assert.match(e.message, /could not be confirmed/i);
      return true;
    });
    assert.equal(f.state().run.status, "RUNNING");
    assert.equal(f.state().results.length, 0);
    assert.equal(f.state().audit.length, 0);
    f.recover();
    assert.equal((await persistEvalEvidence(f.database, input)).kind, "recorded");
    assert.deepEqual(await persistEvalEvidence(f.database, input), { kind: "not-running" });
    assert.equal(f.state().results.length, 1);
    assert.equal(f.state().audit.length, 1);
  }
});

test("stored evidence uses the existing bounded summary and detail lengths", async () => {
  const f = fixture();
  const result = await persistEvalEvidence(f.database, { ...input, status: "ERROR", summary: "s".repeat(400), detail: "d".repeat(900) });
  assert.equal(result.kind, "recorded");
  assert.equal(f.state().run.summary?.toString().length, 240);
  assert.equal(f.state().results[0].detail?.toString().length, 600);
  assert.equal(f.state().audit[0].detail, "Fixture task: " + "d".repeat(120));
});
