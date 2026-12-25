import { test } from "node:test";
import assert from "node:assert/strict";
import { drizzle } from "drizzle-orm/pg-proxy";
import { boardChannelRows, boardInboxRows, inboundTokenForBoard, mayRevealInboundCredentials } from "./board-inbound-credentials.ts";

const A = "80000000-0000-4000-8000-000000000001";
const B = "80000000-0000-4000-8000-000000000002";
const userId = "80000000-0000-4000-8000-000000000003";
const otherId = "80000000-0000-4000-8000-000000000004";
const actor = (role: string, workspaceId = A, user = userId) => ({ userId: user, workspaceId, role });
// Fictional test strings, not real credentials.
const channelToken = "fixture-channel-bearer";
const inboxToken = "fixture-inbox-bearer";
const now = "2026-12-25 00:00:00+00";

test("only a live same-account, same-workspace writer can reveal inbound credentials", () => {
  for (const role of ["owner", "operator", "member"]) {
    const a = actor(role);
    assert.equal(mayRevealInboundCredentials(A, a, a, true, null), true);
    assert.equal(mayRevealInboundCredentials(A, a, a, false, B), true, "signed-in membership outranks demo cookie");
    assert.equal(mayRevealInboundCredentials(A, a, actor("viewer"), true, null), false);
    assert.equal(mayRevealInboundCredentials(A, a, actor(role, B), false, A), false);
    assert.equal(mayRevealInboundCredentials(A, a, actor(role, A, otherId), false, A), false);
    assert.equal(mayRevealInboundCredentials(A, a, null, false, A), false, "revoked bound actor must not fall back to demo");
  }
  for (const role of ["viewer", "invalid", ""]) {
    assert.equal(mayRevealInboundCredentials(A, actor(role), actor(role), true, null), false);
    assert.equal(mayRevealInboundCredentials(A, actor(role), actor("owner"), false, A), false, "an old read-only request cannot inherit new rights");
  }
  assert.equal(mayRevealInboundCredentials(A, actor("owner", B), actor("owner", B), false, A), false);
  assert.equal(mayRevealInboundCredentials(A, null, actor("owner"), false, A), false);
});
test("demo reveal requires the actual matching cookie, only when required sign-in is disabled", () => {
  assert.equal(mayRevealInboundCredentials(A, null, null, false, A), true);
  assert.equal(mayRevealInboundCredentials(A, null, null, false, B), false);
  assert.equal(mayRevealInboundCredentials(A, null, null, false, null), false);
  assert.equal(mayRevealInboundCredentials(A, null, null, true, A), false);
  assert.equal(mayRevealInboundCredentials(A, null, actor("viewer"), false, A), false);
});
test("actual Drizzle board queries select null instead of either credential for read-only contexts", async () => {
  let reveal = false;
  let calls = 0;
  const proxy = drizzle(async (query, params) => {
    calls++;
    assert.match(query, /"workspace_id" = \$1/);
    assert.deepEqual(params, [A]);
    if (reveal) assert.match(query, /"token"/);
    else { assert.doesNotMatch(query, /"token"/); assert.match(query, /\bnull\b/); }
    if (query.includes('from "channels"')) return { rows: [[
      A, A, null, "Fixture channel", "webhook", "https://fixture.invalid", reveal ? channelToken : null, true,
      null, null, null, null, 0, 0, null, now,
    ]] };
    assert.match(query, /from "agent_inboxes"/);
    return { rows: [[A, A, otherId, reveal ? inboxToken : null, "fixture-inbox", '["fixture@example.invalid"]', true, null, now]] };
  }) as unknown as Parameters<typeof boardChannelRows>[0];
  for (const context of [
    { bound: actor("viewer"), current: actor("viewer"), required: true, cookie: null },
    { bound: actor("owner"), current: actor("viewer"), required: true, cookie: null },
    { bound: actor("operator"), current: actor("operator", B), required: false, cookie: A },
    { bound: actor("owner"), current: null, required: false, cookie: A },
    { bound: null, current: null, required: true, cookie: A },
    { bound: null, current: null, required: false, cookie: B },
  ]) {
    reveal = mayRevealInboundCredentials(A, context.bound, context.current, context.required, context.cookie);
    assert.equal(reveal, false);
    const [channel] = await boardChannelRows(proxy, A, reveal);
    const [inbox] = await boardInboxRows(proxy, A, reveal);
    assert.equal(channel.name, "Fixture channel");assert.equal(channel.enabled, true);assert.equal(inbox.slug, "fixture-inbox");assert.equal(inbox.enabled, true);
    assert.equal(channel.token, null);assert.equal(inbox.token, null);
    assert.deepEqual(inbox.allowedSenders, ["fixture@example.invalid"]);
    assert.equal(inboundTokenForBoard(channelToken, reveal), null, "serialization remains fail-closed");
    assert.equal(inboundTokenForBoard(inboxToken, reveal), null);
  }
  for (const role of ["owner", "operator", "member", "demo"]) {
    const a = role === "demo" ? null : actor(role);
    reveal = mayRevealInboundCredentials(A, a, a, role !== "demo", role === "demo" ? A : null);
    assert.equal(reveal, true);
    const [channel] = await boardChannelRows(proxy, A, reveal);
    const [inbox] = await boardInboxRows(proxy, A, reveal);
    assert.equal(inboundTokenForBoard(channel.token, reveal), channelToken);
    assert.equal(inboundTokenForBoard(inbox.token, reveal), inboxToken);
  }
  assert.equal(calls, 20);
});
