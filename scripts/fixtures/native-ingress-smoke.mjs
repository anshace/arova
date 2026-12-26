// Real webhook HTTP handlers with a throwaway PostgreSQL schema and synthetic authentication.
// The launcher only points this at its own auth QA app; all receiving workspaces are paused.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { encryptSecret } from "../../src/lib/credentials.ts";
import { channelOccurrenceKeys } from "../../src/lib/channels/channel-occurrence.ts";

export const fixtureCipherKey = "1f".repeat(32);
const sender = "inbound@example.invalid";
const chatId = -12345;
const slackTeam = "TAROVAFIXTURE";
const fixtureId = i => `3d120000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const signed = (secret, prefix, text) => createHmac("sha256", secret).update(prefix).update(text).digest("hex");

async function seed(db, offset, name) {
  const scope = {
    workspace: fixtureId(offset), team: fixtureId(offset + 1), agent: fixtureId(offset + 2),
    slack: fixtureId(offset + 3), telegram: fixtureId(offset + 4), email: fixtureId(offset + 5), inbox: fixtureId(offset + 6),
    slackSecret: `synthetic-slack-${offset}`, telegramSecret: `synthetic-telegram-${offset}`,
    emailSecret: `synthetic-email-${offset}`, inboxSecret: `synthetic-inbox-${offset}`,
  };
  await db.query("insert into workspaces(id,name,paused_at) values($1,$2,now())", [scope.workspace, name]);
  await db.query("insert into teams(id,workspace_id,name) values($1,$2,'Synthetic inbound team')", [scope.team, scope.workspace]);
  await db.query("insert into agents(id,workspace_id,team_id,name,role) values($1,$2,$3,'Synthetic inbox seat','Fixture')", [scope.agent, scope.workspace, scope.team]);
  const allow = JSON.stringify([sender]);
  const encrypted = encryptSecret(JSON.stringify({ botToken: "never-delivered", signingSecret: scope.slackSecret }), fixtureCipherKey);
  await db.query("insert into channel_connections(id,workspace_id,name,kind,envelope,external_id,allowed_senders,team_id) values($1,$2,'Synthetic Slack','slack',$3,$4,$5,$6)", [scope.slack, scope.workspace, encrypted, slackTeam, JSON.stringify(["U_FIXTURE"]), scope.team]);
  const mail = encryptSecret(JSON.stringify({ allowedSenders: [sender] }), fixtureCipherKey);
  await db.query("insert into credentials(workspace_id,label,kind,envelope) values($1,'fixture-mail','smtp',$2)", [scope.workspace, mail]);
  await db.query("insert into channels(id,workspace_id,team_id,name,kind,target,token,credential_label) values($1,$2,$3,'Synthetic mail','email','',$4,'fixture-mail'),($5,$2,$3,'Synthetic chat','telegram',$6,$7,null)", [scope.email, scope.workspace, scope.team, scope.emailSecret, scope.telegram, String(chatId), scope.telegramSecret]);
  await db.query("insert into agent_inboxes(id,workspace_id,agent_id,slug,token,allowed_senders) values($1,$2,$3,$4,$5,$6)", [scope.inbox, scope.workspace, scope.agent, `fixture-${offset}`, scope.inboxSecret, allow]);
  return scope;
}

export async function assertNativeIngress(t, base, observer) {
  assert.equal(new URL(base).hostname, "localhost");
  const left = await seed(observer, 20, "Fixture A");
  const right = await seed(observer, 40, "Fixture B");
  const rows = async (q, args) => (await observer.query(q, args)).rows;
  function routes(scope) {
    const send = async (path, data, headers = () => ({})) => {
      const raw = JSON.stringify(data);
      const response = await fetch(base + path, {
        method: "POST", signal: AbortSignal.timeout(12_000),
        headers: { "content-type": "application/json", ...headers(raw) }, body: raw,
      });
      return { status: response.status, ...await response.json() };
    };
    return {
      slack: (id, from = "U_FIXTURE", secret = scope.slackSecret) => {
        const stamp = String(Math.floor(Date.now() / 1000));
        return send("/api/channels/slack", { type: "event_callback", team_id: slackTeam, event_id: id, event: { type: "app_mention", channel: "C_FIXTURE", user: from, text: "Synthetic Slack evidence." } }, raw => ({
          "x-slack-request-timestamp": stamp, "x-slack-signature": "v0=" + signed(secret, `v0:${stamp}:`, raw),
        }));
      },
      telegram: (id, text = "Synthetic Telegram evidence.", chat = chatId) => send("/api/channels/telegram", { update_id: id, message: { chat: { id: chat }, from: { id: 123 }, text } }, () => ({ "x-telegram-bot-api-secret-token": scope.telegramSecret })),
      email: (id, text = "Synthetic email evidence.", from = sender, channelId = scope.email) => send("/api/channels/email-inbound", { channelId, from, text, messageId: id }, raw => ({ "x-arova-signature": "sha256=" + signed(scope.emailSecret, "", raw) })),
      inbox: (id, text = "Synthetic inbox evidence.", from = sender) => send(`/api/inbox/${scope.inboxSecret}`, { from, text, messageId: id }),
    };
  }
  const a = routes(left), b = routes(right);
  const count = async (workspace, kind) => (await rows("select count(*)::int as n from jobs where workspace_id=$1 and created_by=$2", [workspace, kind]))[0].n;
  const assertQueued = async (kind, id, label) => {
    const sends = new Map([["slack", a.slack], ["telegram", a.telegram], ["email", a.email], ["inbox", a.inbox]]);
    const before = await count(left.workspace, kind);
    const batch = await Promise.all(Array.from({ length: 4 }, () => sends.get(kind)(id)));
    assert.equal(batch.filter(r => r.status === 202 && r.queued).length, 1, label);
    assert.equal(batch.filter(r => r.duplicate || r.status === 202 && !r.queued).length, 3);
    assert.equal(await count(left.workspace, kind), before + 1);
    assert.equal(await count(right.workspace, kind), 0);
    assert.equal(new Set(batch.map(r => r.jobId).filter(Boolean)).size, 1);
  };

  await t.test("overlapping actual Slack, Telegram, email and inbox requests resolve one admitted job per occurrence and tenant", async () => {
    await assertQueued("slack", "slack-exact-fixture", "signed Slack receipt");
    await assertQueued("telegram", 8123, "Telegram update");
    await assertQueued("email", "email-exact-fixture", "normalized email message");
    await assertQueued("inbox", "inbox-exact-fixture", "seat inbox message");
    const leftRows = await rows("select status,attempts from jobs where workspace_id=$1", [left.workspace]);
    assert.equal(leftRows.length, 4);
    assert.ok(leftRows.every(r => r.status === "QUEUED" && r.attempts === 0));
    assert.deepEqual(await rows("select external_id,status from channel_events where connection_id=$1", [left.slack]), [{ external_id: "slack-exact-fixture", status: "QUEUED" }]);
    assert.deepEqual(await rows("select role from messages where workspace_id=$1", [left.workspace]), Array.from({ length: 3 }, () => ({ role: "user" })));
    assert.deepEqual(await rows("select count(*)::int as n from jobs j join messages m on m.id::text=j.payload->>'messageId' and m.workspace_id=j.workspace_id where j.workspace_id=$1 and j.created_by='inbox' and m.agent_id=$2", [left.workspace, left.agent]), [{ n: 1 }]);
    for (const result of await Promise.all([b.slack("slack-exact-fixture"), b.telegram(8123), b.email("email-exact-fixture"), b.inbox("inbox-exact-fixture")])) {
      assert.equal(result.status, 202);
      assert.equal(result.queued, true);
    }
    assert.equal((await rows("select count(*)::int as n from jobs where workspace_id=$1", [right.workspace]))[0].n, 4);
  });

  await t.test("wrong connection, sender, malformed identifiers, and over-bound input create no admitted work", async () => {
    const invalid = [
      [await a.slack("wrong-signature", "U_FIXTURE", "synthetic-wrong-secret"), 401],
      [await a.slack("refused-sender", "U_OTHER"), 200],
      [await a.telegram(8124, "Synthetic wrong chat.", -12346), 401],
      [await a.telegram(undefined), 400],
      [await a.email("foreign-channel", "Synthetic wrong tenant.", sender, right.email), 401],
      [await a.email("wrong-sender", "Synthetic refused sender.", "other@example.invalid"), 200],
      [await a.email(" "), 400],
      [await a.inbox("wrong-sender", "Synthetic refused sender.", "other@example.invalid"), 200],
      [await a.inbox(" "), 400],
      [await a.inbox("large-body", "x".repeat(1_048_577)), 413],
    ];
    for (const [result, status] of invalid) {
      assert.equal(result.status, status);
      assert.notEqual(result.queued, true);
    }
    assert.equal((await rows("select count(*)::int as n from jobs where workspace_id=$1", [left.workspace]))[0].n, 4);
  });

  await t.test("absent email/inbox identifiers stay distinct; a legacy receipt is not rewritten", async () => {
    const results = await Promise.all([a.email(undefined), a.email(undefined), a.inbox(undefined), a.inbox(undefined)]);
    assert.ok(results.every(result => result.status === 202 && result.queued === true));
    assert.equal(new Set(results.map(result => result.jobId)).size, 4);
    const legacy = fixtureId(900);
    const key = `inbox:${left.inbox}:legacy-identity`;
    await observer.query("insert into jobs(id,workspace_id,kind,subject_id,idempotency_key,payload,created_by) values($1,$2,'inbox_message',$3,$4,$5,'inbox')", [legacy, left.workspace, left.agent, key, { agentId: left.agent }]);
    const result = await a.inbox("legacy-identity");
    assert.equal(result.status, 202);
    assert.equal(result.queued, false);
    assert.equal(result.jobId, legacy);
    assert.deepEqual(await rows("select payload from jobs where id=$1", [legacy]), [{ payload: { agentId: left.agent } }]);
  });

  await t.test("late native persistence errors roll back each ingress claim, and same-ID retries admit once", async () => {
    await observer.query("alter table channel_events add constraint fixture_reject_late_status check (external_id <> 'slack-late-fixture' or status <> 'QUEUED')");
    await observer.query("alter table messages add constraint fixture_reject_late_message check (content <> 'Synthetic late fixture.')");
    const retry = [
      ["slack", () => a.slack("slack-late-fixture")],
      ["telegram", () => a.telegram(9123, "Synthetic late fixture.")],
      ["email", () => a.email("email-late-fixture", "Synthetic late fixture.")],
      ["inbox", () => a.inbox("inbox-late-fixture", "Synthetic late fixture.")],
    ];
    const before = await Promise.all(retry.map(([kind]) => count(left.workspace, kind)));
    const messagesBefore = await rows("select id from messages where workspace_id=$1 order by id", [left.workspace]);
    try {
      for (const [, attempt] of retry) assert.equal((await attempt()).status, 503);
      assert.deepEqual(await Promise.all(retry.map(([kind]) => count(left.workspace, kind))), before);
      assert.deepEqual(await rows("select id from messages where workspace_id=$1 order by id", [left.workspace]), messagesBefore);
      assert.deepEqual(await rows("select id from channel_events where external_id='slack-late-fixture'"), []);
    } finally {
      await observer.query("alter table messages drop constraint fixture_reject_late_message");
      await observer.query("alter table channel_events drop constraint fixture_reject_late_status");
    }
    for (const [, attempt] of retry) {
      const admitted = await attempt();
      assert.equal(admitted.status, 202);
      assert.equal(admitted.queued, true);
    }
    assert.deepEqual(await Promise.all(retry.map(([kind]) => count(left.workspace, kind))), before.map(n => n + 1));
  });
  await t.test("native synchronous generic channel receipts stay bound to the originating connection", async () => {
    // Generic ingress is synchronous. Give its fixture channels empty teams so even
    // an unexpected fresh admission cannot reach a model or run an external action.
    const input = "Synthetic generic channel evidence.";
    const currentKey = "fixture-shared-current";
    const legacyKey = "fixture-shared-legacy";
    const teamA = fixtureId(60), teamB = fixtureId(61);
    await observer.query("insert into teams(id,workspace_id,name) values($1,$2,'Empty generic fixture A'),($3,$4,'Empty generic fixture B')",
      [teamA, left.workspace, teamB, right.workspace]);
    const channels = [
      { id: fixtureId(62), token: "synthetic-generic-62", scope: left, team: teamA },
      { id: fixtureId(63), token: "synthetic-generic-63", scope: left, team: teamA },
      { id: fixtureId(64), token: "synthetic-generic-64", scope: right, team: teamB },
    ];
    for (const c of channels) {
      await observer.query("insert into channels(id,workspace_id,team_id,name,kind,token) values($1,$2,$3,'Synthetic generic receipt','webhook',$4)",
        [c.id, c.scope.workspace, c.team, c.token]);
    }
    const seedReceipt = async (c, ordinal, callerKey, event, status, detail) => {
      const runId = fixtureId(ordinal);
      const key = event === "inbound.v2"
        ? channelOccurrenceKeys(c.scope.workspace, c.id, c.token, input, callerKey).scoped
        : callerKey;
      await observer.query("insert into runs(id,workspace_id,agent_id,title,status,summary,idempotency_key) values($1,$2,$3,'Synthetic generic run',$4,'Not the receipt projection',$5)",
        [runId, c.scope.workspace, c.scope.agent, status, key]);
      if (detail !== null) {
        await observer.query("insert into channel_deliveries(workspace_id,channel_id,direction,event,status,detail,run_id) values($1,$2,'in',$3,$4,$5,$6)",
          [c.scope.workspace, c.id, event, status, detail, runId]);
      }
      return runId;
    };
    const aRun = await seedReceipt(channels[0], 65, currentKey, "inbound.v2", "COMPLETED", "Receipt A.");
    const bRun = await seedReceipt(channels[1], 66, currentKey, "inbound.v2", "FAILED", "Receipt B.");
    const cRun = await seedReceipt(channels[2], 67, currentKey, "inbound.v2", "COMPLETED", "Receipt C.");
    const legacyA = await seedReceipt(channels[0], 68, legacyKey, "inbound", "COMPLETED", "Legacy A.");
    const legacyC = await seedReceipt(channels[2], 69, legacyKey, "inbound", "FAILED", "Legacy C.");
    await seedReceipt(channels[0], 70, "fixture-unconfirmed", "inbound.v2", "RUNNING", null);

    const footprint = () => rows(`
      select
        (select jsonb_agg(jsonb_build_array(c.id, c.last_inbound_at) order by c.id) from channels c where c.id = any($1::uuid[])) as cooldowns,
        (select jsonb_agg(jsonb_build_array(d.channel_id, d.event, d.status, d.detail, d.run_id) order by d.id) from channel_deliveries d where d.channel_id = any($1::uuid[])) as receipts,
        (select jsonb_agg(jsonb_build_array(r.id, r.status, r.summary, r.idempotency_key) order by r.id) from runs r where r.workspace_id = any($2::uuid[])) as runs,
        (select count(*)::int from messages where workspace_id = any($2::uuid[])) as messages,
        (select count(*)::int from events where workspace_id = any($2::uuid[])) as events,
        (select count(*)::int from jobs where workspace_id = any($2::uuid[])) as jobs
    `, [channels.map(c => c.id), [left.workspace, right.workspace]]);
    const before = await footprint();
    const send = async (c, key, message = input) => {
      const res = await fetch(base + `/api/channels/${c.token}`, {
        method: "POST", signal: AbortSignal.timeout(12_000),
        headers: { "content-type": "application/json", "idempotency-key": key },
        body: JSON.stringify({ text: message }),
      });
      return { status: res.status, body: await res.json() };
    };
    const replay = async (c, key, httpStatus, runId, status, summary) => {
      const response = await send(c, key);
      assert.equal(response.status, httpStatus);
      assert.deepEqual(
        [response.body.runId, response.body.status, response.body.summary, response.body.deduplicated],
        [runId, status, summary, true],
      );
    };
    await Promise.all([
      replay(channels[0], currentKey, 200, aRun, "COMPLETED", "Receipt A."),
      replay(channels[0], currentKey, 200, aRun, "COMPLETED", "Receipt A."),
      replay(channels[1], currentKey, 502, bRun, "FAILED", "Receipt B."),
      replay(channels[2], currentKey, 200, cRun, "COMPLETED", "Receipt C."),
      replay(channels[0], legacyKey, 200, legacyA, "COMPLETED", "Legacy A."),
      replay(channels[2], legacyKey, 502, legacyC, "FAILED", "Legacy C."),
    ]);
    for (const response of await Promise.all([
      send(channels[1], legacyKey),
      send(channels[0], "fixture-unconfirmed"),
    ])) {
      assert.equal(response.status, 409);
      assert.equal(response.body.runId, undefined);
      assert.equal(response.body.summary, undefined);
    }
    assert.equal((await send(channels[0], "fixture-body", "x".repeat(1_048_577))).status, 413);
    assert.deepEqual(await footprint(), before, "receipt lookup and refused requests must not admit or mutate work");
  });

}
