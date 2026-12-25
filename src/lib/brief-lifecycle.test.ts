import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { messages, runs, runSteps } from "../db/schema.ts";
import { commitBriefReport, readBriefRunState } from "./brief-lifecycle.ts";

const workspaceId = "20000000-0000-4000-8000-000000000001";
const runId = "20000000-0000-4000-8000-000000000002";
const teamId = "20000000-0000-4000-8000-000000000003";
const author = { id: "20000000-0000-4000-8000-000000000004", name: "Lead" };
const input = { workspaceId, runId, teamId, briefId: "brief-fixture", author,
  reply: { kind: "channel_summary", content: "Report", metadata: { usedPeers: ["Peer"] } },
  summary: "Run summary", stepDetail: "six characters",
};
const dialect = new PgDialect();

function fixture(status = "RUNNING", lateFailure = false) {
  let liveStatus = status;
  const posts: Record<string, unknown>[] = [], steps: Record<string, unknown>[] = [], trace: string[] = [];
  const database = {
    select: () => ({ from: (table: unknown) => {
      assert.equal(table, runs);
      return { where: (filter: SQL) => {
        const query = dialect.sqlToQuery(filter);
        assert.match(query.sql, /"runs"\."workspace_id" = \$1/);
        assert.match(query.sql, /"runs"\."id" = \$2/);
        assert.deepEqual(query.params, [workspaceId, runId]);
        return { limit: (count: number) => {
          assert.equal(count, 1);
          return Promise.resolve(liveStatus === "MISSING" ? [] : [{ status: liveStatus, summary: "stored summary" }]);
        } };
      } };
    } }),
    transaction: async (body: (tx: unknown) => Promise<unknown>) => {
      let stagedStatus = liveStatus;
      const stagedPosts: Record<string, unknown>[] = [], stagedSteps: Record<string, unknown>[] = [];
      trace.push("begin");
      const tx = {
        update: (table: unknown) => {
          assert.equal(table, runs);
          return { set: (values: Record<string, unknown>) => {
            assert.equal(values.status, "COMPLETED");
            assert.equal(values.summary, input.summary);
            assert.ok(values.completedAt instanceof Date);
            return { where: (filter: SQL) => {
              const query = dialect.sqlToQuery(filter);
              assert.deepEqual(query.params, [workspaceId, runId, "RUNNING"]);
              assert.match(query.sql, /"runs"\."workspace_id" = \$1/);
              assert.match(query.sql, /"runs"\."id" = \$2/);
              assert.match(query.sql, /"runs"\."status" = \$3/);
              return { returning: async () => {
                trace.push("claim");
                if (stagedStatus !== "RUNNING") return [];
                stagedStatus = "COMPLETED";
                return [{ id: runId }];
              } };
            } };
          } };
        },
        insert: (table: unknown) => ({ values: (value: Record<string, unknown>) => {
          if (table === messages) {
            trace.push("post");
            assert.equal(value.workspaceId, workspaceId);
            assert.equal(value.teamId, teamId);
            assert.equal(value.role, "assistant");
            assert.deepEqual(value.metadata, { usedPeers: ["Peer"], briefId: input.briefId, runId, authoredBy: author.id, authoredByName: author.name });
            stagedPosts.push(value);
            return { returning: async () => [{ id: "post-id", ...value }] };
          }
          assert.equal(table, runSteps);
          trace.push("step");
          assert.deepEqual(value, { workspaceId, runId, title: "Report posted", detail: input.stepDetail });
          if (lateFailure) throw new Error("synthetic late insert failure");
          stagedSteps.push(value);
          return Promise.resolve([]);
        } }),
      };
      try {
        const result = await body(tx);
        liveStatus = stagedStatus;
        posts.push(...stagedPosts);
        steps.push(...stagedSteps);
        trace.push("commit");
        return result;
      } catch (error) {
        trace.push("rollback");
        throw error;
      }
    },
  };
  return { database, posts, steps, trace, status: () => liveStatus };
}

test("brief state reads are scoped and preserve the actual stored terminal state", async () => {
  const db = fixture("TIMED_OUT");
  assert.deepEqual(await readBriefRunState(db.database as unknown as Parameters<typeof readBriefRunState>[0], workspaceId, runId), { status: "TIMED_OUT", summary: "stored summary" });
  const missing = fixture("MISSING");
  assert.equal(await readBriefRunState(missing.database as unknown as Parameters<typeof readBriefRunState>[0], workspaceId, runId), null);
});

test("successful report, completion and step commit together and the same run cannot post twice", async () => {
  const db = fixture();
  const database = db.database as unknown as Parameters<typeof commitBriefReport>[0];
  assert.equal((await commitBriefReport(database, input))?.content, "Report");
  assert.deepEqual(db.trace, ["begin", "claim", "post", "step", "commit"]);
  assert.equal(db.status(), "COMPLETED");
  assert.equal(db.posts.length, 1);
  assert.equal(db.steps.length, 1);
  assert.equal(await commitBriefReport(database, input), null);
  assert.equal(db.posts.length, 1);
  assert.equal(db.steps.length, 1);
});

test("a terminal state wins the exact guard and creates no completed report or step", async () => {
  for (const status of ["CANCELLED", "FAILED", "TIMED_OUT", "COMPLETED", "MISSING"]) {
    const db = fixture(status);
    assert.equal(await commitBriefReport(db.database as unknown as Parameters<typeof commitBriefReport>[0], input), null, status);
    assert.equal(db.status(), status);
    assert.equal(db.posts.length, 0);
    assert.equal(db.steps.length, 0);
    assert.deepEqual(db.trace, ["begin", "claim", "commit"]);
  }
});

test("failure writing the final report step rolls back the completion and post", async () => {
  const db = fixture("RUNNING", true);
  await assert.rejects(commitBriefReport(db.database as unknown as Parameters<typeof commitBriefReport>[0], input), /late insert failure/);
  assert.deepEqual(db.trace, ["begin", "claim", "post", "step", "rollback"]);
  assert.equal(db.status(), "RUNNING");
  assert.deepEqual(db.posts, []);
  assert.deepEqual(db.steps, []);
});
