import { test, after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createHmac } from "node:crypto";
import { getTableName, type Table } from "drizzle-orm";

const EMAIL_ID = "00000000-0000-4000-8000-000000000001";
const SECRET = "synthetic-signing-fixture";
const MAX_BYTES = 1024 * 1024;
const fixture = { reads: [] as string[], writes: 0 };
const db = {
  select() {
    return { from(table: Table) {
      const name = getTableName(table);
      return { where() { const query = { async limit() {
        fixture.reads.push(name);
        if (name === "channels") return [{ id: EMAIL_ID, kind: "email", token: SECRET, workspaceId: "fixture-workspace", teamId: "fixture-team", name: "fixture", credentialLabel: null, enabled: true }];
        if (name === "teams") return [{ id: "fixture-team" }];
        if (name === "channel_connections") return [{ id: "fixture-connection", kind: "slack", enabled: true, envelope: "synthetic-envelope" }];
        throw new Error("unexpected fixture table");
      } }; return { ...query, orderBy() { return query; } }; } };
    } };
  },
  insert() { fixture.writes++; throw new Error("unexpected write"); },
  update() { fixture.writes++; throw new Error("unexpected write"); },
};
Object.assign(globalThis, { __arovaSignedIngressFixture: { fixture, db, secret: SECRET } });
const stub = (source: string) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db") return { url: stub("export const db = globalThis.__arovaSignedIngressFixture.db;"), shortCircuit: true };
    if (specifier === "@/lib/credentials") return { url: stub("export const decryptSecret = () => JSON.stringify({ signingSecret: globalThis.__arovaSignedIngressFixture.secret, botToken: 'synthetic-not-a-token' });"), shortCircuit: true };
    if (specifier === "@/lib/work-queue") return { url: stub("export const enqueueJob = () => { globalThis.__arovaSignedIngressFixture.fixture.writes++; throw new Error('unexpected queue'); };"), shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../../", import.meta.url)).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
after(() => hooks.deregister());

const emailSign = (bytes: Uint8Array) => "sha256=" + createHmac("sha256", SECRET).update(bytes).digest("hex");
const slackSign = (bytes: Uint8Array, stamp: string) => "v0=" + createHmac("sha256", SECRET).update(`v0:${stamp}:`).update(bytes).digest("hex");
const encode = (value: string) => new TextEncoder().encode(value);

test("signed ingress refuses oversized or malformed envelopes before a database lookup", async () => {
  const { NextRequest } = await import("next/server");
  const email = await import("../../app/api/channels/email-inbound/route.ts");
  const slack = await import("../../app/api/channels/slack/route.ts");
  const request = (path: string, body: string | ReadableStream<Uint8Array<ArrayBuffer>>, length?: string) =>
    new NextRequest(`http://localhost/api/channels/${path}`, { method: "POST", body, duplex: "half", headers: {
      "content-type": "application/json",
      ...(length !== undefined ? { "content-length": length } : {}),
    } });

  for (const [path, handler] of [["email-inbound", email.POST], ["slack", slack.POST]] as const) {
    fixture.reads.length = 0;
    assert.equal((await handler(request(path, "{}", String(MAX_BYTES + 1)))).status, 413);
    assert.equal((await handler(request(path, "{}", "invalid"))).status, 400);
    assert.equal((await handler(request(path, "{", undefined))).status, 400);
    assert.equal((await handler(request(path, "null"))).status, 400);
    assert.equal((await handler(request(path, "[]"))).status, 400);
    assert.equal((await handler(request(path, "{}", "1"))).status, 400);

    let produced = 0, cancelled = false;
    const chunk = new Uint8Array(64 * 1024);
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        if (produced >= 20) { controller.close(); return; }
        produced++; controller.enqueue(chunk);
      },
      cancel() { cancelled = true; },
    });
    assert.equal((await handler(request(path, body))).status, 413);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(cancelled);
    assert.ok(produced < 20);
    assert.deepEqual(fixture.reads, []);
  }
  assert.equal((await email.POST(request("email-inbound", JSON.stringify({ channelId: "not-a-uuid", text: "fixture" })))).status, 400);
  assert.equal((await email.POST(request("email-inbound", JSON.stringify({ channelId: EMAIL_ID, text: { not: "text" } })))).status, 400);
  assert.equal((await slack.POST(request("slack", JSON.stringify({ team_id: { not: "a string" } })))).status, 400);
  assert.deepEqual(fixture.reads, []);
  assert.equal(fixture.writes, 0);
});

test("signatures verify the exact received bytes without normalizing the JSON envelope", async () => {
  const { NextRequest } = await import("next/server");
  const email = await import("../../app/api/channels/email-inbound/route.ts");
  const slack = await import("../../app/api/channels/slack/route.ts");
  const emailText = ` \n {"channelId":"${EMAIL_ID}", "from":"fixture@example.invalid", "text":"fixture é 😀", "messageId":"fixture-message"} \n`;
  const emailBytes = encode("\uFEFF" + emailText);
  const emailRequest = (bytes: Uint8Array<ArrayBuffer>, sig: string) => new NextRequest("http://localhost/api/channels/email-inbound", {
    method: "POST", body: bytes, headers: { "x-arova-signature": sig, "content-type": "application/json" },
  });
  fixture.reads.length = 0;
  const accepted = await email.POST(emailRequest(emailBytes, emailSign(emailBytes)));
  assert.equal(accepted.status, 200, "a signature over exact UTF-8 bytes must verify");
  assert.match((await accepted.json()).refused, /allow-list/);
  assert.deepEqual(fixture.reads, ["channels", "teams"], "verified email still reaches the sender allow-list");
  fixture.reads.length = 0;
  assert.equal((await email.POST(emailRequest(emailBytes, emailSign(encode(emailText))))).status, 401, "a differently encoded envelope is not the signed body");
  assert.deepEqual(fixture.reads, ["channels"]);

  const stamp = String(Math.floor(Date.now() / 1000));
  const slackText = ' { "type":"url_verification", "team_id":"T-fixture", "challenge":"fixture-✓" } ';
  const slackBytes = encode("\uFEFF" + slackText);
  const slackRequest = (bytes: Uint8Array<ArrayBuffer>, sig: string) => new NextRequest("http://localhost/api/channels/slack", {
    method: "POST", body: bytes, headers: { "x-slack-request-timestamp": stamp, "x-slack-signature": sig, "content-type": "application/json" },
  });
  fixture.reads.length = 0;
  const verified = await slack.POST(slackRequest(slackBytes, slackSign(slackBytes, stamp)));
  assert.equal(verified.status, 200, "valid Slack verification event remains supported");
  assert.deepEqual(await verified.json(), { challenge: "fixture-✓" });
  assert.deepEqual(fixture.reads, ["channel_connections"]);
  const regular = encode(slackText);
  assert.equal((await slack.POST(slackRequest(regular, slackSign(regular, stamp)))).status, 200);
  assert.equal((await slack.POST(slackRequest(slackBytes, slackSign(regular, stamp)))).status, 401);
  assert.equal(fixture.writes, 0, "no real message, delivery, or queue effects");
});
