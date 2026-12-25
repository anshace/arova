import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import { PgDialect } from "drizzle-orm/pg-core";
import { agents, events, memberships, sessions, workspaces } from "../db/schema.ts";
import { hashSessionToken } from "./auth-admission.ts";
import { createRestoredWorkspace, switchAuthenticatedWorkspace, listAuthenticatedWorkspaces, DORMANT_RESTORE_STATES, restoredMessageKind, restoredRunStatus } from "./auth-restore-lifecycle.ts";

const sourceWorkspace = "30000000-0000-4000-8000-000000000001";
const ownerId = "30000000-0000-4000-8000-000000000002";
const viewerId = "30000000-0000-4000-8000-000000000003";
const foreignWorkspace = "30000000-0000-4000-8000-000000000004";
const token = "synthetic-current-session";
const otherToken = "synthetic-other-browser";
const source = { userId: ownerId, workspaceId: sourceWorkspace };
const draft = { name: "Fixture restore", timezone: "UTC", messageCount: 1 };
const expiry = new Date("2027-01-01T00:00:00Z");
const clock = new Date("2026-12-25T00:00:00Z");
const dialect = new PgDialect();
type Session = { id: string; userId: string; workspaceId: string; tokenHash: string; expiresAt: Date; lastUsedAt?: Date };
type Member = { id: string; userId: string; workspaceId: string; role: string; removedAt: Date | null };
type Workspace = { id: string; name: string; pausedAt: Date | null; timezone: string };

function fixture() {
  const state = {
    now: clock,
    workspaces: [{ id: sourceWorkspace, name: "Source", pausedAt: null, timezone: "UTC" }, { id: foreignWorkspace, name: "Foreign", pausedAt: null, timezone: "UTC" }] as Workspace[],
    memberships: [
      { id: randomUUID(), userId: ownerId, workspaceId: sourceWorkspace, role: "owner", removedAt: null },
      { id: randomUUID(), userId: viewerId, workspaceId: sourceWorkspace, role: "viewer", removedAt: null },
    ] as Member[],
    sessions: [
      { id: randomUUID(), userId: ownerId, workspaceId: sourceWorkspace, tokenHash: hashSessionToken(token), expiresAt: expiry },
      { id: randomUUID(), userId: ownerId, workspaceId: sourceWorkspace, tokenHash: hashSessionToken(otherToken), expiresAt: expiry },
      { id: randomUUID(), userId: viewerId, workspaceId: sourceWorkspace, tokenHash: hashSessionToken("viewer-fixture"), expiresAt: expiry },
    ] as Session[],
    importedRows: [] as Record<string, unknown>[],
    events: [] as Record<string, unknown>[],
    traces: [] as string[],
  };
  const database = {
    transaction: async (body: (tx: unknown) => Promise<unknown>) => {
      const snapshot = structuredClone({ workspaces: state.workspaces, memberships: state.memberships, sessions: state.sessions, importedRows: state.importedRows, events: state.events });
      state.traces.push("begin");
      const select = (fields: Record<string, unknown>) => {
        let table: unknown;
        let filter: SQL;
        let locked = false;
        const rows = () => {
          const query = dialect.sqlToQuery(filter);
          const p = query.params;
          if (table === sessions) {
            assert.match(query.sql, /"sessions"\."expires_at" > statement_timestamp\(\)/);
            if (fields.workspaceId) {
              assert.ok(locked);
              state.traces.push("lock_session");
              return state.sessions.filter(s => s.tokenHash === p[0] && s.userId === p[1] && s.workspaceId === p[2] && s.expiresAt > state.now);
            }
            state.traces.push("recheck_expiry");
            return state.sessions.filter(s => s.id === p[0] && s.tokenHash === p[1] && s.expiresAt > state.now);
          }
          assert.equal(table, memberships);
          assert.ok(locked);
          assert.match(query.sql, /"memberships"\."removed_at" is null/);
          state.traces.push("lock_memberships");
          return state.memberships.filter(m => m.userId === p[0] && p.slice(1).includes(m.workspaceId) && m.removedAt === null);
        };
        const chain = {
          from: (value: unknown) => { table = value; return chain; },
          where: (value: SQL) => { filter = value; return chain; },
          limit: () => chain,
          orderBy: () => chain,
          for: (mode: string) => { assert.equal(mode, "update"); locked = true; return chain; },
          then: (resolve: (result: unknown[]) => void, reject: (err: unknown) => void) => { try { resolve(rows()); } catch (error) { reject(error); } },
        };
        return chain;
      };
      const insert = (table: unknown) => {
        let data: Record<string, unknown>;
        const rows = () => {
          if (table === workspaces) {
            const workspace = { id: randomUUID(), ...data } as Workspace;
            state.workspaces.push(workspace); state.traces.push("workspace_insert"); return [workspace];
          }
          if (table === memberships) {
            state.memberships.push({ id: randomUUID(), removedAt: null, ...data } as Member); state.traces.push("member_insert");
          } else if (table === agents) {
            state.importedRows.push(data); state.traces.push("data_insert");
          } else if (table === events) {
            state.events.push(data); state.traces.push("audit_insert");
          } else throw new Error("unexpected table");
          return [];
        };
        const chain = {
          values: (value: Record<string, unknown>) => { data = value; return chain; },
          returning: () => Promise.resolve(rows()),
          then: (resolve: (result: unknown[]) => void, reject: (err: unknown) => void) => { try { resolve(rows()); } catch (error) { reject(error); } },
        };
        return chain;
      };
      const tx = {
        select, insert,
        execute: async (query: SQL) => {
          const statement = dialect.sqlToQuery(query).sql;
          if (statement === "set local lock_timeout = '5s'") { state.traces.push("switch_lock_timeout"); return; }
          assert.equal(statement, "select pg_advisory_xact_lock(1095913302, 1)");
          state.traces.push("switch_global_lock");
        },
        update: (table: unknown) => {
          assert.equal(table, sessions);
          return { set: (data: Partial<Session>) => ({ where: (filter: SQL) => ({ returning: () => {
            const q = dialect.sqlToQuery(filter); const p = q.params;
            assert.match(q.sql, /"sessions"\."expires_at" > statement_timestamp\(\)/);
            const row = state.sessions.find(s => s.id === p[0] && s.userId === p[1] && s.workspaceId === p[2] && s.tokenHash === p[3] && s.expiresAt > state.now);
            if (!row) return Promise.resolve([]);
            state.traces.push("switch_exact_session"); Object.assign(row, data); return Promise.resolve([{ expiresAt: row.expiresAt }]);
          } }) }) };
        },
      };
      try { const result = await body(tx); state.traces.push("commit"); return result; }
      catch (error) { Object.assign(state, snapshot); state.traces.push("rollback"); throw error; }
    },
  } as unknown as Parameters<typeof createRestoredWorkspace>[0];
  return { state, database };
}

test("restore creates dormant rows and only the importing owner's destination membership, with source/session unchanged", async () => {
  const f = fixture();
  const oldSessions = structuredClone(f.state.sessions);
  const result = await createRestoredWorkspace(f.database, source, token, draft, async (tx, workspaceId) => {
    await tx.insert(agents).values({ workspaceId, name: "Fixture seat", role: "operator", status: DORMANT_RESTORE_STATES.agentStatus });
    return { imported: 1 };
  });
  assert.ok(result.ok);
  assert.notEqual(result.workspaceId, sourceWorkspace);
  assert.equal(result.sourceWorkspaceId, sourceWorkspace);
  assert.ok(f.state.workspaces.find(w => w.id === result.workspaceId)?.pausedAt);
  assert.deepEqual(f.state.memberships.filter(m => m.workspaceId === result.workspaceId).map(m => [m.userId, m.role]), [[ownerId, "owner"]]);
  assert.equal(f.state.memberships.filter(m => m.workspaceId === sourceWorkspace).length, 2);
  assert.deepEqual(f.state.sessions, oldSessions, "restore is not implicit workspace switching");
  assert.equal(f.state.importedRows[0].workspaceId, result.workspaceId);
  assert.equal(f.state.importedRows[0].status, "PAUSED");
  assert.equal(f.state.events[0].workspaceId, result.workspaceId);
  assert.deepEqual(f.state.traces, ["begin", "lock_session", "lock_memberships", "workspace_insert", "member_insert", "data_insert", "recheck_expiry", "audit_insert", "commit"]);
});

test("expired, stale, removed, or nonowner sessions cannot write a restored workspace", async () => {
  for (const scenario of ["stale", "expired", "removed", "viewer"]) {
    const f = fixture();
    const sourceActor = scenario === "viewer" ? { userId: viewerId, workspaceId: sourceWorkspace } : source;
    const raw = scenario === "viewer" ? "viewer-fixture" : scenario === "stale" ? "wrong-fixture" : token;
    if (scenario === "expired") f.state.now = new Date("2027-01-02T00:00:00Z");
    if (scenario === "removed") f.state.memberships[0].removedAt = new Date();
    const result = await createRestoredWorkspace(f.database, sourceActor, raw, draft, async () => { assert.fail("unauthorized restore must not reach data persistence"); });
    assert.equal(result.ok, false);
    assert.equal(f.state.workspaces.length, 2);
    assert.equal(f.state.memberships.length, 2);
    assert.equal(f.state.importedRows.length, 0);
    assert.equal(f.state.events.length, 0);
  }
});

test("partial restore errors and mid-flight expiry roll back destination, membership, data and audit", async () => {
  for (const scenario of ["malformed", "expiry"]) {
    const f = fixture();
    const before = structuredClone({ workspaces: f.state.workspaces, memberships: f.state.memberships, sessions: f.state.sessions });
    const run = createRestoredWorkspace(f.database, source, token, draft, async (tx, workspaceId) => {
      await tx.insert(agents).values({ workspaceId, name: "Fixture seat", role: "operator", status: "PAUSED" });
      if (scenario === "malformed") throw new Error("fixture validation failure");
      f.state.now = new Date("2027-01-02T00:00:00Z");
      return {};
    });
    if (scenario === "malformed") await assert.rejects(run, /fixture validation/);
    else {
      const result = await run;
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.status, 409);
    }
    assert.deepEqual({ workspaces: f.state.workspaces, memberships: f.state.memberships, sessions: f.state.sessions }, before);
    assert.equal(f.state.importedRows.length, 0);
    assert.equal(f.state.events.length, 0);
    assert.ok(f.state.traces.includes("rollback"));
  }
});

test("explicit switch rotates only this browser session and can safely return to the original workspace", async () => {
  const f = fixture();
  const restore = await createRestoredWorkspace(f.database, source, token, draft, async () => ({}));
  assert.ok(restore.ok);
  const newId = restore.workspaceId;
  const first = await switchAuthenticatedWorkspace(f.database, source, token, newId);
  assert.ok(first.ok && !first.unchanged);
  const switchStart = f.state.traces.indexOf("switch_lock_timeout");
  assert.deepEqual(f.state.traces.slice(switchStart, switchStart + 4), ["switch_lock_timeout", "switch_global_lock", "lock_session", "lock_memberships"]);
  assert.equal(first.workspaceId, newId);
  assert.deepEqual(first.expiresAt, expiry);
  assert.equal(f.state.sessions.length, 3);
  assert.equal(f.state.sessions[0].workspaceId, newId);
  assert.equal(f.state.sessions[0].tokenHash, hashSessionToken(first.token));
  assert.notEqual(f.state.sessions[0].tokenHash, hashSessionToken(token));
  assert.equal(f.state.sessions[1].workspaceId, sourceWorkspace);
  assert.equal(f.state.sessions[1].tokenHash, hashSessionToken(otherToken));
  assert.equal((await switchAuthenticatedWorkspace(f.database, source, token, newId)).ok, false, "stale token cannot switch again");
  const back = await switchAuthenticatedWorkspace(f.database, { userId: ownerId, workspaceId: newId }, first.token, sourceWorkspace);
  assert.ok(back.ok && !back.unchanged);
  assert.equal(f.state.sessions[0].workspaceId, sourceWorkspace);
  assert.ok(!f.state.memberships.some(m => m.removedAt));
});

test("workspace switch cannot invent a membership, use a removed membership, or change role", async () => {
  const f = fixture();
  assert.equal((await switchAuthenticatedWorkspace(f.database, source, token, foreignWorkspace)).ok, false);
  f.state.memberships.push({ id: randomUUID(), userId: ownerId, workspaceId: foreignWorkspace, role: "viewer", removedAt: new Date() });
  assert.equal((await switchAuthenticatedWorkspace(f.database, source, token, foreignWorkspace)).ok, false);
  assert.equal(f.state.sessions[0].workspaceId, sourceWorkspace);
  f.state.memberships[2].removedAt = null;
  const switched = await switchAuthenticatedWorkspace(f.database, source, token, foreignWorkspace);
  assert.ok(switched.ok && !switched.unchanged);
  assert.equal(f.state.memberships[2].role, "viewer");
  assert.equal(f.state.memberships[0].role, "owner");
});

test("restored automation defaults disabled and in-flight runs or proposals are not replayable", () => {
  assert.deepEqual(DORMANT_RESTORE_STATES, { agentStatus: "PAUSED", routineEnabled: false, goalStatus: "paused", watchEnabled: false, skillStatus: "draft" });
  for (const status of ["QUEUED", "RUNNING", undefined, "unexpected"]) assert.equal(restoredRunStatus(status), "CANCELLED");
  for (const status of ["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "SKIPPED"]) assert.equal(restoredRunStatus(status), status);
  assert.equal(restoredMessageKind(), "message");
});

test("workspace selector queries only the verified actor's active valid memberships", async () => {
  let includeSource = true;
  const proxy = drizzle(async (query, params) => {
    assert.match(query, /"memberships"\."user_id" = \$1/);
    assert.match(query, /"memberships"\."removed_at" is null/);
    assert.match(query, /"memberships"\."role" in /);
    assert.equal(params[0], ownerId);
    assert.deepEqual(params.slice(1), ["owner", "operator", "viewer", "member"]);
    const rest = [[foreignWorkspace, "Other member workspace", "2026-12-25 00:00:00+00", "member"]];
    return { rows: includeSource ? [[sourceWorkspace, "Source", null, "owner"], ...rest] : rest };
  }) as unknown as Parameters<typeof listAuthenticatedWorkspaces>[0];
  assert.deepEqual(await listAuthenticatedWorkspaces(proxy, source), [
    { id: sourceWorkspace, name: "Source", role: "owner", paused: false },
    { id: foreignWorkspace, name: "Other member workspace", role: "operator", paused: true },
  ]);
  includeSource = false;
  assert.deepEqual(await listAuthenticatedWorkspaces(proxy, source), [], "revoked source cannot list other workspaces");
});
