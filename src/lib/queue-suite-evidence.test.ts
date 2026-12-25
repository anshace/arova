import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { evalSuites, events, jobs, suiteRuns } from "../db/schema.ts";
import { finishQueuedSuitePreflightFailure, persistQueuedSuiteEvidence, queuedSuiteClaimCurrent, queuedSuiteReference, type QueuedSuiteClaim } from "./queue-suite-evidence.ts";

type Row = Record<string, unknown>;
const claim: QueuedSuiteClaim = { jobId: "fixture-job", workspaceId: "fixture-workspace", workerId: "fixture-worker", attempt: 2 };
const evidence = {
  suiteId: "fixture-suite", agentId: "fixture-agent", status: "SKIPPED" as const,
  counts: { passed: 0, failed: 0, skipped: 1, errored: 0, modelCalls: 0 },
  expectedTaskCount: 2, availableTaskCount: 1, startedAt: new Date(100), finishedAt: new Date(200),
};
type State = { job: Row; suite: Row | null; history: Row[]; audit: Row[] };

function fixture(jobPatch: Row = {}, suitePatch: Row | null = {}, failure?: "audit" | "ack") {
  let state: State = {
    job: { id: claim.jobId, workspaceId: claim.workspaceId, kind: "eval_suite", status: "RUNNING", workerId: claim.workerId, attempts: claim.attempt, leaseUntil: new Date(10), ...jobPatch },
    suite: suitePatch === null ? null : { id: evidence.suiteId, workspaceId: claim.workspaceId, agentId: evidence.agentId, name: "Fixture suite", status: "READY", startedAt: null, ...suitePatch },
    history: [], audit: [],
  };
  const operations: string[] = [];
  const dialect = new PgDialect();
  const owns = (row: Row, predicate: SQL) => {
    const { params, sql } = dialect.sqlToQuery(predicate);
    assert.deepEqual(params, [claim.jobId, claim.workspaceId, "eval_suite", "RUNNING", claim.workerId, claim.attempt]);
    assert.doesNotMatch(sql, /lease_until/);
    return ["id", "workspaceId", "kind", "status", "workerId", "attempts"].every((key, i) => row[key] === params[i]);
  };
  const query = (draft: State) => ({
    select() { return { from(table: unknown) { return { where(predicate: SQL) { return { limit(n: number) {
      assert.equal(n, 1);
      const select = () => {
        if (table === jobs) return owns(draft.job, predicate) ? [{ id: draft.job.id }] : [];
        assert.equal(table, evalSuites);
        const { params } = dialect.sqlToQuery(predicate);
        assert.deepEqual(params, [evidence.suiteId, claim.workspaceId, evidence.agentId]);
        return draft.suite && ["id", "workspaceId", "agentId"].every((key, i) => draft.suite?.[key] === params[i]) ? [draft.suite] : [];
      };
      return Object.assign(Promise.resolve(select()), { async for(lock: string) {
        assert.equal(lock, "update");
        operations.push(table === jobs ? "job lock" : "suite lock");
        return select();
      } });
    } }; } }; } }; },
    insert(table: unknown) {
      if (table === suiteRuns) return { values(values: Row) { return { async returning() {
        operations.push("history"); draft.history.push(values); return [{ id: "fixture-history" }];
      } }; } };
      assert.equal(table, events);
      return { async values(values: Row) {
        operations.push("audit");
        if (failure === "audit") throw new Error("late audit refusal");
        draft.audit.push(values);
      } };
    },
    update(table: unknown) { return { set(values: Row) { return { where(predicate: SQL) {
      if (table === jobs) return { async returning() {
        operations.push("job completion");
        if (!owns(draft.job, predicate)) return [];
        Object.assign(draft.job, values); return [{ id: draft.job.id }];
      } };
      assert.equal(table, evalSuites);
      const { params, sql } = dialect.sqlToQuery(predicate);
      assert.equal(params[0], evidence.suiteId);
      assert.equal(params[1], claim.workspaceId);
      assert.match(sql, /started_at.*is null.*or.*started_at.*<=/);
      operations.push("summary");
      if (draft.suite && (!draft.suite.startedAt || new Date(draft.suite.startedAt as Date).getTime() <= evidence.startedAt.getTime())) Object.assign(draft.suite, values);
      return Promise.resolve();
    } }; } }; },
  });
  const db = {
    ...query(state),
    async transaction<T>(fn: (tx: unknown) => Promise<T>) {
      const draft = structuredClone(state);
      const result = await fn(query(draft));
      state = draft;
      if (failure === "ack") throw new Error("lost commit acknowledgment");
      return result;
    },
  };
  return { database: db as unknown as Parameters<typeof persistQueuedSuiteEvidence>[0] & Parameters<typeof queuedSuiteClaimCurrent>[0] & Parameters<typeof finishQueuedSuitePreflightFailure>[0], state: () => state, operations };
}

test("legacy references agree, conflicting/malformed/missing references are unavailable", () => {
  const suite = "ea000000-0000-4000-8000-000000000006";
  for (const pair of [[suite, null], [null, suite], [suite, suite.toUpperCase()]] as const) assert.equal(queuedSuiteReference(pair[0], pair[1]), suite);
  for (const pair of [[null, null], [suite, "bad"], [null, {}], [suite, "ea000000-0000-4000-8000-000000000007"], ["bad", suite]] as const) assert.equal(queuedSuiteReference(pair[0], pair[1]), null);
});

test("current owner commits all queued terminal records; elapsed lease does not mean ownership transferred", async () => {
  const f = fixture();
  assert.equal(await queuedSuiteClaimCurrent(f.database, claim), true);
  assert.equal(await persistQueuedSuiteEvidence(f.database, claim, evidence), "committed");
  const result = f.state();
  assert.deepEqual(f.operations, ["job lock", "suite lock", "history", "summary", "audit", "job completion"]);
  assert.equal(result.job.status, "SUCCEEDED");
  assert.equal(result.job.leaseUntil, null);
  assert.equal(result.job.lastError, null);
  assert.equal(result.suite?.status, "SKIPPED");
  assert.equal(result.history[0].workspaceId, claim.workspaceId);
  assert.equal(result.history[0].suiteId, evidence.suiteId);
  assert.equal(result.history[0].expectedTaskCount, 2);
  assert.equal(result.history[0].availableTaskCount, 1);
  assert.equal(result.history[0].trigger, "queue");
  assert.equal(result.history[0].gateVerdict, null);
  assert.equal(result.audit[0].type, "suite.scheduled_run");
  assert.equal(await persistQueuedSuiteEvidence(f.database, claim, evidence), "not-owned");
  assert.equal(f.state().history.length, 1);
});

test("wrong workspace, worker, attempt, job kind or cancelled job cannot record evidence", async () => {
  for (const patch of [{ workspaceId: "foreign" }, { workerId: "new-worker" }, { attempts: 3 }, { kind: "routine" }, { status: "CANCELLED" }]) {
    const f = fixture(patch);
    assert.equal(await queuedSuiteClaimCurrent(f.database, claim), false);
    assert.equal(await persistQueuedSuiteEvidence(f.database, claim, evidence), "not-owned");
    assert.deepEqual(f.operations, ["job lock"]);
    assert.equal(f.state().history.length, 0);
    assert.equal(f.state().audit.length, 0);
  }
});

test("missing, wrong-workspace or reassigned suite cannot receive a successful aggregate", async () => {
  for (const patch of [null, { workspaceId: "foreign" }, { agentId: "different-agent" }]) {
    const f = fixture({}, patch);
    assert.equal(await persistQueuedSuiteEvidence(f.database, claim, evidence), "suite-unavailable");
    assert.equal(f.state().job.status, "RUNNING");
    assert.equal(f.state().history.length, 0);
    assert.equal(f.state().audit.length, 0);
  }
});

test("a late older run keeps its history but cannot overwrite a newer-started summary", async () => {
  const f = fixture({}, { startedAt: new Date(250), status: "COMPLETE", passed: 2 });
  assert.equal(await persistQueuedSuiteEvidence(f.database, claim, evidence), "committed");
  assert.equal(f.state().suite?.status, "COMPLETE");
  assert.equal(f.state().suite?.passed, 2);
  assert.equal(f.state().history[0].status, "SKIPPED");
  assert.equal(f.state().job.status, "SUCCEEDED");
});

test("late audit rejection rolls back history, summary and job, while a lost ACK is not cancellation", async () => {
  const f = fixture({}, {}, "audit");
  const before = structuredClone(f.state());
  await assert.rejects(persistQueuedSuiteEvidence(f.database, claim, evidence), /late audit refusal/);
  assert.deepEqual(f.state(), before);
  assert.deepEqual(f.operations, ["job lock", "suite lock", "history", "summary", "audit"]);
  const unacknowledged = fixture({}, {}, "ack");
  await assert.rejects(persistQueuedSuiteEvidence(unacknowledged.database, claim, evidence), /lost commit acknowledgment/);
  assert.equal(unacknowledged.state().job.status, "SUCCEEDED");
  assert.equal(unacknowledged.state().history.length, 1);
  assert.equal(await queuedSuiteClaimCurrent(f.database, claim), true);
});

test("missing suite is FAILED; read-only preparation failures respect attempt bounds and exact ownership", async () => {
  const f = fixture();
  assert.equal(await finishQueuedSuitePreflightFailure(f.database, claim, 9, "unavailable"), true);
  assert.equal(f.state().job.status, "FAILED");
  assert.equal(f.state().job.leaseUntil, null);
  const retry = fixture();
  assert.equal(await finishQueuedSuitePreflightFailure(retry.database, claim, 3, "preflight"), true);
  assert.equal(retry.state().job.status, "RETRYING");
  assert.ok(retry.state().job.runAt instanceof Date);
  const exhausted = fixture();
  assert.equal(await finishQueuedSuitePreflightFailure(exhausted.database, claim, 2, "preflight"), true);
  assert.equal(exhausted.state().job.status, "FAILED");
  const stale = fixture({ attempts: 3 });
  assert.equal(await finishQueuedSuitePreflightFailure(stale.database, claim, 9, "preflight"), false);
  assert.equal(stale.state().job.status, "RUNNING");
});
