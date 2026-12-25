import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { events, memberships, sessions, users, workspaces } from "../db/schema.ts";
import { hashSessionToken, persistVerifiedSignIn } from "./auth-admission.ts";
import { loadEnrollmentPolicy, verifiedEnrollmentEmail, type EnrollmentPolicy } from "./auth-enrollment.ts";

const issuer = "https://fixture-issuer.invalid";
const ownerEmail = "owner@example.invalid";
const operatorEmail = "operator@example.invalid";
const policy = loadEnrollmentPolicy({ REQUIRE_SIGNIN: "1", AUTH_BOOTSTRAP_OWNER_EMAIL: ownerEmail, AUTH_ALLOWED_SIGNIN_EMAILS: operatorEmail });
const dialect = new PgDialect();

type FixtureUser = { id: string; issuer: string; subject: string; email: string; name: string; picture: string };
type FixtureMembership = { id: string; workspaceId: string; userId: string; role: string; removedAt: Date | null };
type FixtureWorkspace = { id: string; name: string };

function fixture() {
  const state = {
    users: [] as FixtureUser[],
    memberships: [] as FixtureMembership[],
    workspaces: [] as FixtureWorkspace[],
    sessions: [] as Record<string, unknown>[],
    events: [] as Record<string, unknown>[],
    writes: [] as string[],
    locks: 0,
  };
  let afterLock = Promise.resolve();
  const database = {
    transaction: async (body: (tx: unknown) => Promise<unknown>) => {
      let unlock: (() => void) | undefined;
      let locked = false;
      const requireLock = () => assert.ok(locked, "admission must resolve all reads and writes after the transaction lock");
      const select = (fields?: Record<string, unknown>, distinct = false) => {
        let table: unknown;
        let filter: SQL;
        let rowLocked = false;
        const perform = () => {
          requireLock();
          const query = dialect.sqlToQuery(filter);
          const params = query.params;
          if (table === users) return state.users.filter(u => u.issuer === params[0] && u.subject === params[1]).slice(0, 1);
          if (table === workspaces) return state.workspaces.filter(w => w.id === params[0]).slice(0, 1);
          assert.equal(table, memberships);
          if (fields?.count) return [{ count: state.memberships.filter(m => m.workspaceId === params[0] && m.role === "owner" && !m.removedAt).length }];
          if (distinct) return [...new Set(state.memberships.filter(m => !m.removedAt).map(m => m.workspaceId))].slice(0, 2).map(workspaceId => ({ workspaceId }));
          if (fields?.workspaceId) {
            return query.sql.includes('"memberships"."user_id"')
              ? state.memberships.filter(m => m.userId === params[0] && !m.removedAt).slice(0, 1)
              : state.memberships.filter(m => m.role === "owner" && !m.removedAt).slice(0, 1);
          }
          if (fields?.id) return state.memberships.filter(m => m.userId === params[0] && m.removedAt).slice(0, 1);
          assert.ok(rowLocked, "existing membership must be locked before evaluating its role");
          return state.memberships.filter(m => m.workspaceId === params[0] && m.userId === params[1]).slice(0, 1);
        };
        const chain = {
          from: (value: unknown) => { table = value; return chain; },
          where: (value: SQL) => { filter = value; return chain; },
          orderBy: () => chain,
          limit: () => chain,
          for: (mode: string) => { assert.equal(mode, "update"); rowLocked = true; return chain; },
          then: (resolve: (rows: unknown[]) => void, reject: (reason: unknown) => void) => { try { resolve(perform()); } catch (error) { reject(error); } },
        };
        return chain;
      };
      const insert = (table: unknown) => {
        let value: Record<string, unknown>;
        const perform = () => {
          requireLock();
          const name = getTableName(table as typeof users);
          state.writes.push(name);
          if (table === users) {
            const user = state.users.find(u => u.issuer === value.issuer && u.subject === value.subject);
            if (user) { Object.assign(user, value); return [user]; }
            const record = { id: randomUUID(), ...value } as FixtureUser;
            state.users.push(record); return [record];
          }
          if (table === workspaces) {
            const record = { id: randomUUID(), ...value } as FixtureWorkspace;
            state.workspaces.push(record); return [record];
          }
          if (table === memberships) {
            assert.ok(!state.memberships.some(m => m.workspaceId === value.workspaceId && m.userId === value.userId), "no duplicate membership");
            state.memberships.push({ id: randomUUID(), removedAt: null, ...value } as FixtureMembership);
          } else if (table === sessions) {
            state.sessions.push(value);
          } else if (table === events) {
            state.events.push(value);
          } else throw new Error("unexpected fixture table");
          return [];
        };
        const chain = {
          values: (data: Record<string, unknown>) => { value = data; return chain; },
          onConflictDoUpdate: () => chain,
          returning: () => Promise.resolve(perform()),
          then: (resolve: (rows: unknown[]) => void, reject: (reason: unknown) => void) => { try { resolve(perform()); } catch (error) { reject(error); } },
        };
        return chain;
      };
      const tx = {
        execute: async (query: SQL) => {
          const statement = dialect.sqlToQuery(query).sql;
          if (statement === "set local lock_timeout = '5s'") { assert.equal(locked, false); return; }
          assert.equal(statement, "select pg_advisory_xact_lock(1095913302, 1)");
          const predecessor = afterLock;
          afterLock = new Promise<void>(resolve => { unlock = resolve; });
          await predecessor;
          locked = true;
          state.locks++;
        },
        select,
        selectDistinct: (fields: Record<string, unknown>) => select(fields, true),
        insert,
        update: (table: unknown) => {
          requireLock();
          assert.equal(table, memberships, "only legacy demo membership promotion can update a row");
          return { set: (data: Record<string, unknown>) => ({ where: (query: SQL) => ({ returning: () => {
            const id = dialect.sqlToQuery(query).params[0];
            const m = state.memberships.find(row => row.id === id && !row.removedAt);
            if (!m) return Promise.resolve([]);
            state.writes.push("membership_promoted"); Object.assign(m, data); return Promise.resolve([{ id }]);
          } }) }) };
        },
      };
      try { return await body(tx); } finally { locked = false; unlock?.(); }
    },
  } as unknown as Parameters<typeof persistVerifiedSignIn>[0];
  const add = (subject: string, role: string, workspaceId: string, removedAt: Date | null = null) => {
    const user: FixtureUser = { id: randomUUID(), issuer, subject, email: "legacy@example.invalid", name: "Fixture person", picture: "" };
    state.users.push(user);
    state.memberships.push({ id: randomUUID(), workspaceId, userId: user.id, role, removedAt });
    return user;
  };
  const attempt = (subject: string, email: string, verified: boolean, config: EnrollmentPolicy = policy, claimedWorkspaceId?: string, identityIssuer = issuer) =>
    persistVerifiedSignIn(database, { issuer: identityIssuer, identity: { subject, email, name: "Fixture person", picture: "" }, claimedWorkspaceId, sessionDays: 30 }, { policy: config, verifiedEmail: verifiedEnrollmentEmail({ email, email_verified: verified }) });
  return { state, add, attempt };
}

test("production rejects arbitrary, unverified and operator-only fresh identities before any writes", async () => {
  const f = fixture();
  for (const [subject, email, verified] of [["arbitrary", "other@example.invalid", true], ["unverified", ownerEmail, false], ["operator", operatorEmail, true]] as const) {
    const result = await f.attempt(subject, email, verified);
    assert.equal(result.ok, false);
    assert.deepEqual(f.state.writes, []);
  }
  assert.equal(f.state.users.length, 0);
  assert.equal(f.state.workspaces.length, 0);
  assert.equal(f.state.sessions.length, 0);
});

test("concurrent fresh bootstrap contenders re-read after the lock; only one owner and workspace are minted", async () => {
  const f = fixture();
  const results = await Promise.all([
    f.attempt("bootstrap-a", ownerEmail, true),
    f.attempt("bootstrap-b", ownerEmail, true, policy, undefined, "https://second-fixture-issuer.invalid"),
  ]);
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal(f.state.users.length, 1);
  assert.equal(f.state.workspaces.length, 1);
  assert.equal(f.state.memberships.filter(m => m.role === "owner").length, 1);
  assert.equal(f.state.sessions.length, 1);
  assert.equal(f.state.locks, 2);
  const success = results.find(result => result.ok);
  assert.ok(success?.ok);
  assert.equal(f.state.sessions[0].tokenHash, hashSessionToken(success.token));
  assert.notEqual(f.state.sessions[0].tokenHash, success.token);
});

test("explicit new operator joins the existing owner workspace; an arbitrary or bootstrap-only identity cannot join", async () => {
  const f = fixture();
  const owner = await f.attempt("bootstrap", ownerEmail, true);
  assert.ok(owner.ok);
  const existingWorkspace = owner.actor.workspaceId;
  const unrelated = randomUUID();
  f.state.workspaces.push({ id: unrelated, name: "Unclaimed fixture" });
  const operator = await f.attempt("new-member", operatorEmail, true, policy, unrelated);
  assert.ok(operator.ok);
  assert.equal(operator.actor.workspaceId, existingWorkspace);
  assert.equal(operator.actor.role, "operator");
  const before = f.state.writes.length;
  assert.equal((await f.attempt("arbitrary", "other@example.invalid", true)).ok, false);
  assert.equal((await f.attempt("bootstrap-other", ownerEmail, true, policy, undefined, "https://other-fixture-issuer.invalid")).ok, false);
  assert.equal(f.state.writes.length, before);
  assert.equal(f.state.memberships.filter(m => m.role === "owner").length, 1);
});

test("existing legitimate memberships survive missing/unverified claims and ownerless workspaces without automatic promotion", async () => {
  const f = fixture();
  const workspaceId = randomUUID();
  f.state.workspaces.push({ id: workspaceId, name: "Ownerless fixture" });
  f.add("existing", "operator", workspaceId);
  const missingConfig = loadEnrollmentPolicy({ REQUIRE_SIGNIN: "1" });
  const result = await f.attempt("existing", "changed@example.invalid", false, missingConfig);
  assert.ok(result.ok);
  assert.equal(result.actor.role, "operator");
  assert.equal(result.actor.workspaceId, workspaceId);
  const same = await f.attempt("existing", ownerEmail, true);
  assert.ok(same.ok);
  assert.equal(same.actor.role, "operator", "matching bootstrap must not silently promote an active member");
  assert.equal(f.state.memberships[0].role, "operator");
  assert.ok(!f.state.writes.includes("membership_promoted"));
});

test("removed production identities cannot use enrollment or a different cookie to create a session or workspace", async () => {
  const f = fixture();
  const workspaceId = randomUUID();
  f.state.workspaces.push({ id: workspaceId, name: "Old fixture" });
  f.add("removed", "operator", workspaceId, new Date());
  const requested = randomUUID();
  f.state.workspaces.push({ id: requested, name: "Other fixture" });
  const result = await f.attempt("removed", ownerEmail, true, policy, requested);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /access.*removed/i);
  assert.deepEqual(f.state.writes, []);
  assert.equal(f.state.sessions.length, 0);
  assert.ok(f.state.memberships[0].removedAt);
});

test("optional demo keeps automatic first-owner and member enrollment", async () => {
  const f = fixture();
  const demo = loadEnrollmentPolicy({});
  const owner = await f.attempt("first", "first@example.invalid", false, demo);
  assert.ok(owner.ok);
  assert.equal(owner.actor.role, "owner");
  const member = await f.attempt("second", "second@example.invalid", false, demo);
  assert.ok(member.ok);
  assert.equal(member.actor.role, "operator");
  assert.equal(member.actor.workspaceId, owner.actor.workspaceId);
});

test("repeated concurrent sign-ins by the same bootstrap identity share the single existing owner membership", async () => {
  const f = fixture();
  const results = await Promise.all([f.attempt("same-owner", ownerEmail, true), f.attempt("same-owner", ownerEmail, true)]);
  assert.equal(results.filter(result => result.ok).length, 2);
  assert.equal(f.state.workspaces.length, 1);
  assert.equal(f.state.users.length, 1);
  assert.equal(f.state.memberships.length, 1);
  assert.equal(f.state.memberships[0].role, "owner");
  assert.equal(f.state.sessions.length, 2, "separate legitimate logins each receive a session");
});

test("explicit new bootstrap can recover only an unambiguous occupied ownerless workspace", async () => {
  const f = fixture();
  const one = randomUUID();
  f.state.workspaces.push({ id: one, name: "Ownerless fixture" });
  f.add("existing-operator", "operator", one);
  const owner = await f.attempt("new-bootstrap", ownerEmail, true);
  assert.ok(owner.ok);
  assert.equal(owner.actor.workspaceId, one);
  assert.equal(owner.actor.role, "owner");
  assert.equal(f.state.workspaces.length, 1);

  const ambiguous = fixture();
  for (const subject of ["first", "second"]) {
    const workspaceId = randomUUID();
    ambiguous.state.workspaces.push({ id: workspaceId, name: "Ownerless fixture" });
    ambiguous.add(subject, "operator", workspaceId);
  }
  const denied = await ambiguous.attempt("new-bootstrap", ownerEmail, true);
  assert.equal(denied.ok, false);
  assert.deepEqual(ambiguous.state.writes, []);
});
