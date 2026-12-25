// Independent-session PostgreSQL and actual authenticated HTTP QA. Synthetic identities only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile, readdir, unlink } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { assertNativeIngress, fixtureCipherKey } from "./native-ingress-smoke.mjs";
import { hashSessionToken, persistVerifiedSignIn } from "../../src/lib/auth-admission.ts";
import { loadEnrollmentPolicy } from "../../src/lib/auth-enrollment.ts";
import { governWorkspaceMembership } from "../../src/lib/auth-member-governance.ts";
import { lockMembershipMutations } from "../../src/lib/auth-membership-lock.ts";
import { createRestoredWorkspace } from "../../src/lib/auth-restore-lifecycle.ts";
import { buildRestorePlan } from "../../src/lib/restore-plan.ts";
import { persistRestorePlan } from "../../src/lib/restore-persist.ts";

const dbName = "arova_auth_acceptance";
const bootstrapEmail = "bootstrap@example.invalid";
const operatorEmail = "operator@example.invalid";
const viewerEmail = "viewer@example.invalid";
const policy = loadEnrollmentPolicy({
  REQUIRE_SIGNIN: "1", AUTH_BOOTSTRAP_OWNER_EMAIL: bootstrapEmail,
  AUTH_ALLOWED_SIGNIN_EMAILS: [operatorEmail, viewerEmail].join(","),
});
const admission = (database, subject, email) => persistVerifiedSignIn(database, {
  issuer: "https://idp.example.invalid", identity: { subject, email, name: subject, picture: "" }, sessionDays: 1,
}, { policy, verifiedEmail: email });
const sourceAgent = "e2100000-0000-4000-8000-000000000001";
const oldAgent = "e2100000-0000-4000-8000-000000000002";
const restoreFixture = {
  kind: "arova-export", version: 1, mode: "full", workspace: { name: "Synthetic dormant fixture", timezone: "UTC" },
  teams: [], agents: [{ id: oldAgent, name: "Suspended synthetic seat", role: "Fixture role", status: "ACTIVE" }],
  messages: [{ id: "e2100000-0000-4000-8000-000000000003", agentId: oldAgent, role: "assistant", content: "Only synthetic evidence.", kind: "approval_request", metadata: { approvalId: oldAgent } }],
  routines: [{ id: "e2100000-0000-4000-8000-000000000004", agentId: oldAgent, name: "Synthetic routine", description: "Never executes", schedule: "Every hour", timezone: "UTC", enabled: true }],
  runs: [], steps: [], memories: [], goals: [], watches: [], skills: [], skillVersions: [], jobs: [{ id: oldAgent }], sessions: [{ id: oldAgent }],
};
const workspaceHeader = "x-arova-workspace";
const assertGranted = (admitted) => { assert.equal(admitted.ok, true, admitted.error); return admitted; };

async function startApp(t, databaseUrl) {
  assert.ok(existsSync(".next/BUILD_ID"), "Use a built Next application.");
  for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    assert.ok(!existsSync(name), `Use a disposable checkout without ${name}.`);
  }
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  const base = `http://localhost:${port}`;
  const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: {
      PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
      REQUIRE_SIGNIN: "1", SCHEDULER_WORKER: "off", DATABASE_URL: databaseUrl.href,
      CREDENTIAL_ENCRYPTION_KEY: fixtureCipherKey,
    }, stdio: ["ignore", "pipe", "pipe"],
  });
  const exit = once(app, "exit");
  t.after(async () => {
    if (app.exitCode !== null || app.signalCode !== null) return;
    app.kill("SIGTERM");
    const kill = setTimeout(() => app.kill("SIGKILL"), 3000).unref();
    try { await exit; } finally { clearTimeout(kill); }
  });
  let log = "";
  for (const pipe of [app.stdout, app.stderr]) pipe.on("data", chunk => { log = (log + chunk).slice(-2000); });
  for (let wait = 0; wait < 120; wait++) {
    if (app.exitCode !== null || app.signalCode !== null) assert.fail(log);
    try {
      if ((await fetch(base + "/api/ready", { signal: AbortSignal.timeout(1000) })).ok) return base;
    } catch { /* Bounded start-up check for the fixture only. */ }
    await delay(100);
  }
  assert.fail(`Could not start the synthetic auth fixture: ${log}`);
}

test("post-hardening identity, restore and tenant isolation against independent PostgreSQL sessions", { timeout: 90_000 }, async t => {
  const address = new URL(process.env.AROVA_AUTH_ACCEPTANCE_DATABASE_URL ?? "postgresql://invalid");
  assert.equal(address.protocol, "postgresql:");
  assert.ok(["127.0.0.1", "db"].includes(address.hostname));
  assert.equal(address.username, "arova");
  assert.equal(address.password, "arova_smoke_fixture");
  assert.equal(address.pathname, `/${dbName}`);
  assert.equal(address.search, "");
  assert.equal(address.hash, "");
  const poolOptions = { connectionString: address.href, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 9000 };
  const a = new pg.Pool({ ...poolOptions, application_name: "arova-auth-fixture-a" });
  const b = new pg.Pool({ ...poolOptions, application_name: "arova-auth-fixture-b" });
  const observer = new pg.Pool({ ...poolOptions, application_name: "arova-auth-fixture-observer" });
  const hold = new pg.Pool({ ...poolOptions, application_name: "arova-auth-fixture-lock-holder" });
  t.after(() => Promise.all([a.end(), b.end(), observer.end(), hold.end()]));
  const qa = drizzle(a), qb = drizzle(b), blocker = drizzle(hold);
  const select = async (q, args) => (await observer.query(q, args)).rows;
  const pids = await Promise.all([a, b, observer, hold].map(async pool => (await pool.query("select pg_backend_pid() as pid")).rows[0].pid));
  assert.equal(new Set(pids).size, 4, "must use physically independent PostgreSQL sessions");
  assert.deepEqual(await select("select count(*)::int as tables from pg_tables where schemaname='public'"), [{ tables: 0 }], "refusing a nonempty database");
  const migrations = (await readdir("drizzle")).filter(file => /^\d{4}_.+\.sql$/.test(file)).sort();
  assert.ok(migrations.length > 1);
  const ddl = await Promise.all(migrations.map(file => readFile(`drizzle/${file}`, "utf8")));
  await observer.query(`BEGIN;\n${ddl.join("\n")}\nCOMMIT;`);

  // Hold the exact application lock, prove that both server sessions have reached it through
  // real DB lock state, then let them race. No inference from timing alone.
  async function overlap(left, right) {
    const acquired = Promise.withResolvers();
    const unblock = Promise.withResolvers();
    const locked = blocker.transaction(async tx => {
      await lockMembershipMutations(tx);
      acquired.resolve();
      await unblock.promise;
    });
    void locked.catch(error => acquired.reject(error));
    await acquired.promise;
    const pair = Promise.allSettled([left(), right()]);
    try {
      const cutoff = Date.now() + 3000;
      for (;;) {
        const { waits } = (await select("select count(*)::int as waits from pg_locks where locktype='advisory' and not granted and pid=any($1::int[])", [pids.slice(0, 2)]))[0];
        if (waits === 2) break;
        if (Date.now() >= cutoff) assert.fail("both application sessions must concurrently wait on the admission/governance lock");
        await delay(20);
      }
    } finally {
      unblock.resolve();
      await locked;
    }
    return (await pair).map(result => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
  }

  let owner;
  await t.test("overlapping first-owner enrollments create one owner, one session and one workspace", async () => {
    const outcomes = await overlap(() => admission(qa, "Fixture bootstrap A", bootstrapEmail), () => admission(qb, "Fixture bootstrap B", bootstrapEmail));
    const accepted = outcomes.filter(r => r.ok);
    assert.equal(accepted.length, 1);
    owner = accepted[0];
    assert.equal(owner.actor.role, "owner");
    assert.match(outcomes.find(r => !r.ok).error, /explicitly allowed/);
    assert.deepEqual(await select("select (select count(*)::int from workspaces) as workspaces, (select count(*)::int from users) as users, (select count(*)::int from sessions) as sessions"), [{ workspaces: 1, users: 1, sessions: 1 }]);
  });
  assert.ok(owner, "bootstrap must succeed before dependent fixture cases");

  await t.test("racing self-demotions cannot remove the last owner", async () => {
    const second = assertGranted(await admission(qb, "Fixture second owner", operatorEmail));
    const { workspaceId } = owner.actor;
    assertGranted(await governWorkspaceMembership(qa, workspaceId, owner.actor, owner.token, { kind: "role", userId: second.actor.userId, role: "owner" }));
    second.actor.role = "owner";
    const { userId: ownerId } = owner.actor;
    const outcomes = await overlap(
      () => governWorkspaceMembership(qa, workspaceId, owner.actor, owner.token, { kind: "role", userId: ownerId, role: "operator" }),
      () => governWorkspaceMembership(qb, workspaceId, second.actor, second.token, { kind: "role", userId: second.actor.userId, role: "operator" }),
    );
    assert.equal(outcomes.filter(outcome => outcome.ok).length, 1);
    assert.match(outcomes.find(outcome => !outcome.ok).error, /last owner/);
    const active = await select("select user_id from memberships where workspace_id=$1 and role='owner' and removed_at is null", [workspaceId]);
    assert.equal(active.length, 1);
    if (active[0].user_id === second.actor.userId) owner = second;
    else assert.equal(active[0].user_id, ownerId);
  });

  const base = await startApp(t, address);
  async function http(path, { method = "GET", token, workspace, body } = {}) {
    const response = await fetch(base + path, {
      method, signal: AbortSignal.timeout(9000), redirect: "manual",
      headers: {
        origin: base, ...(token ? { cookie: `arova_session=${token}` } : {}),
        ...(workspace ? { [workspaceHeader]: workspace } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json(), cookie: response.headers.get("set-cookie") };
  }

  let viewer;
  await t.test("verified owner and viewer see only allowed workspace data; anonymous and viewer writes refuse", async () => {
    viewer = assertGranted(await admission(qb, "Fixture viewer", viewerEmail));
    const { workspaceId } = owner.actor;
    assertGranted(await governWorkspaceMembership(qa, workspaceId, owner.actor, owner.token, { kind: "role", userId: viewer.actor.userId, role: "viewer" }));
    await observer.query("insert into agents(id,workspace_id,name,role) values($1,$2,'Source fixture seat','Fixture')", [sourceAgent, workspaceId]);
    const anonymous = await http("/api/board");
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.data.code, "SIGN_IN_REQUIRED");
    const own = await http("/api/board", { token: owner.token });
    assert.equal(own.status, 200);
    assert.equal(own.data.identity.signedIn.role, "owner");
    assert.ok(own.data.identity.people.length >= 2);
    const read = await http("/api/board", { token: viewer.token });
    assert.equal(read.status, 200);
    assert.equal(read.data.identity.signedIn.role, "viewer");
    assert.deepEqual(read.data.identity.people, []);
    assert.ok(read.data.agents.some(agent => agent.id === sourceAgent));
    const refused = await http("/api/board", { method: "POST", token: viewer.token, workspace: workspaceId, body: { action: "renameWorkspace", name: "Not allowed" } });
    assert.equal(refused.status, 403);
    const deniedRestore = await http("/api/import", { method: "POST", token: viewer.token, workspace: workspaceId, body: restoreFixture });
    assert.equal(deniedRestore.status, 403);
    const cross = await http(`/api/export?mode=full&workspace=ac000000-0000-4000-8000-000000000099`, { token: viewer.token });
    assert.equal(cross.status, 409);
    assert.equal(cross.data.code, "WORKSPACE_CHANGED");
  });

  let mediaPath;
  await t.test("authorized media reads, viewer upload refusal and portable attachment omissions", async () => {
    const workspace = owner.actor.workspaceId;
    const makeForm = () => {
      const form = new FormData();
      form.append("files", new Blob(["Synthetic file evidence."], { type: "text/plain" }), "synthetic.txt");
      return form;
    };
    const upload = token => fetch(base + "/api/upload", {
      method: "POST",
      signal: AbortSignal.timeout(9000),
      headers: { origin: base, cookie: `arova_session=${token}`, [workspaceHeader]: workspace },
      body: makeForm(),
    });
    const denied = await upload(viewer.token);
    assert.equal(denied.status, 403);
    await denied.json();
    const response = await upload(owner.token);
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    assert.equal(result.attachments.length, 1);
    const [file] = result.attachments;
    assert.match(file.id, /^[0-9a-f-]{36}$/);
    assert.match(workspace, /^[0-9a-f-]{36}$/);
    t.after(() => unlink(`.data/attachments/${workspace}/${file.id}`));
    mediaPath = `/api/upload?id=${encodeURIComponent(file.id)}&name=${encodeURIComponent(file.name)}`;
    const media = await fetch(base + mediaPath, { signal: AbortSignal.timeout(9000), headers: { cookie: `arova_session=${viewer.token}` } });
    assert.equal(media.status, 200);
    assert.match(media.headers.get("cache-control") ?? "", /private, no-store/);
    assert.equal(await media.text(), "Synthetic file evidence.");
    const noSession = await http(mediaPath);
    assert.equal(noSession.status, 401);
    await observer.query("insert into messages(workspace_id,agent_id,role,content,attachments) values($1,$2,'user','Portable fixture message',$3)", [workspace, sourceAgent, JSON.stringify([file])]);
    const exported = await http(`/api/export?mode=full&workspace=${workspace}`, { token: viewer.token });
    assert.equal(exported.status, 200);
    assert.deepEqual(exported.data.attachmentCoverage, { bytesIncluded: false, omittedReferences: 1, affectedMessages: 1 });
    assert.deepEqual(exported.data.messages[0].attachments, []);
    assert.equal(exported.data.messages[0].metadata.arovaAttachmentOmission.count, 1);
    const serialized = JSON.stringify(exported.data);
    assert.ok(!serialized.includes(file.id) && !serialized.includes("Synthetic file evidence."));
  });

  await t.test("concurrent new sign-in and removal leave no usable session for the revoked workspace", async () => {
    const { workspaceId } = owner.actor;
    const [removed] = await overlap(
      () => governWorkspaceMembership(qa, workspaceId, owner.actor, owner.token, { kind: "remove", userId: viewer.actor.userId }),
      () => admission(qb, "Fixture viewer", viewerEmail),
    );
    assertGranted(removed);
    assert.deepEqual(await select("select count(*)::int as sessions from sessions where user_id=$1 and workspace_id=$2", [viewer.actor.userId, workspaceId]), [{ sessions: 0 }]);
    assert.equal((await http("/api/board", { token: viewer.token })).status, 401);
    const readmission = await admission(qb, "Fixture viewer", viewerEmail);
    assert.equal(readmission.ok, false);
    assert.match(readmission.error, /access.*removed/);
  });

  await t.test("real dormant restore is atomic; explicit switch invalidates old and stale-workspace writes", async () => {
    const source = owner.actor;
    const plan = buildRestorePlan(restoreFixture);
    const before = await select("select count(*)::int as workspaces from workspaces");
    await assert.rejects(
      createRestoredWorkspace(qa, source, owner.token, { name: plan.name, timezone: plan.timezone, messageCount: plan.messages.length },
        async (tx, id) => { await persistRestorePlan(tx, id, plan); throw new Error("synthetic late persistence failure"); }),
      /synthetic late persistence failure/,
    );
    assert.deepEqual(await select("select count(*)::int as workspaces from workspaces"), before);
    assert.deepEqual(await select("select id from agents where id=$1", [plan.agents[0].id]), []);
    assert.deepEqual(await select("select type from events where type='workspace.imported'"), []);

    const second = (await select("select expires_at from sessions where token_hash=$1", [hashSessionToken(owner.token)]))[0];
    const restored = await http("/api/import", { method: "POST", token: owner.token, workspace: source.workspaceId, body: restoreFixture });
    assert.equal(restored.status, 201, JSON.stringify(restored.data));
    const target = restored.data.workspaceId;
    assert.notEqual(target, source.workspaceId);
    assert.equal(restored.data.sourceWorkspaceId, source.workspaceId);
    assert.equal((await http("/api/board", { token: owner.token })).data.workspace.id, source.workspaceId);
    assert.deepEqual(await select("select paused_at is not null as paused from workspaces where id=$1", [target]), [{ paused: true }]);
    assert.deepEqual(await select("select status, capabilities->'tools' as grants from agents where workspace_id=$1", [target]), [{ status: "PAUSED", grants: [] }]);
    assert.deepEqual(await select("select enabled, next_run_at from routines where workspace_id=$1", [target]), [{ enabled: false, next_run_at: null }]);
    assert.deepEqual(await select("select kind, metadata from messages where workspace_id=$1", [target]), [{ kind: "message", metadata: {} }]);
    assert.deepEqual(await select("select count(*)::int as jobs from jobs where workspace_id=$1", [target]), [{ jobs: 0 }]);
    assert.deepEqual(await select("select type from events where workspace_id=$1", [target]), [{ type: "workspace.imported" }]);

    const switchOnce = () => http("/api/auth/workspace", { method: "POST", token: owner.token, workspace: source.workspaceId, body: { workspaceId: target } });
    const competitors = await Promise.all([switchOnce(), switchOnce()]);
    const [moved] = competitors.filter(response => response.status === 200);
    assert.equal(competitors.filter(response => response.status === 200).length, 1);
    assert.ok(competitors.some(response => [401, 403].includes(response.status)));
    const token = moved.cookie?.match(/^arova_session=([^;]+)/)?.[1];
    assert.ok(token && token !== owner.token);
    assert.match(moved.cookie, /HttpOnly/i);
    assert.deepEqual(await select("select expires_at from sessions where token_hash=$1", [hashSessionToken(token)]), [second]);
    assert.equal((await http("/api/board", { token: owner.token })).status, 401);
    const stale = await http("/api/board", { method: "POST", token, workspace: source.workspaceId, body: { action: "renameWorkspace", name: "Wrong context" } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code, "WORKSPACE_CHANGED");
    const scoped = await http("/api/board", { token });
    assert.equal(scoped.status, 200);
    assert.equal(scoped.data.workspace.id, target);
    assert.ok(scoped.data.agents.every(agent => agent.id !== sourceAgent));
    assert.equal((await http(mediaPath, { token })).status, 404);
  });

  await assertNativeIngress(t, base, observer);
});
