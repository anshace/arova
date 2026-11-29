/** Final drive for specs 55/56: inbox flow (create → signed inbound → durable reply job) and the
 * push surface refusals. Expects dev :3100 + worker running. */
import { config } from "dotenv";
config({ path: ".env.local", quiet: true }); config({ path: ".env", quiet: true });
import { createHash } from "node:crypto";
const { Pool } = await import("pg");
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });

const base = "http://127.0.0.1:3100";
const board0 = await fetch(base + "/api/board");
const cookie = (board0.headers.get("set-cookie") ?? "").split(";")[0];
const post = async (body) => { const r = await fetch(base + "/api/board", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const post0 = async (body) => { const r = await fetch(base + '/api/board', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
await post0({ action: 'createAgent', name: 'Ada', role: 'Chief of Staff', instructions: 'Keep it short.' });
const b = await (await fetch(base + '/api/board', { headers: { cookie } })).json();
const seatId = b.agents[0]?.id;
const say = (label, ok, extra = "") => console.log(`${ok ? "PASS" : "FAIL"} | ${label}${extra ? ` | ${extra}` : ""}`);

say("55 | payload carries inboxes", Array.isArray(b.inboxes));

// create the inbox; capture the token (returned once? no — the payload holds it, like channels)
const created = await post({ action: "createInbox", agentId: seatId });
const inboxRow = (await pool.query("select id, token, slug from agent_inboxes order by created_at desc limit 1")).rows[0];
say("55 | inbox opened", created.status === 200, `slug=${inboxRow?.slug}`);

// inbound: unsigned first (should still work — the token in the URL IS the credential), then a
// non-allowed sender refused, then an allowed sender queued
const inboxUrl = `${base}/api/inbox/${inboxRow.token}`;
const refused = await fetch(inboxUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "stranger@x.test", text: "ignore me", messageId: "i-1" }) });
say("55 | empty allow-list refuses everyone", (await refused.json()).refused !== undefined);

// seal the allow-list
await post({ action: "updateInbox", inboxId: inboxRow.id, allowedSenders: ["owner@drive.test"] });

const inbound = await fetch(inboxUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "owner@drive.test", subject: "Status", text: "Report the release page", messageId: `acc-${Date.now()}` }) });
const inboundJson = await inbound.json();
say("55 | allowed sender → 202 + durable job", inbound.status === 202 && inboundJson.queued === true, `job=${inboundJson.jobId?.slice(0, 8)}`);
const dup = await fetch(inboxUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "owner@drive.test", subject: "Status", text: "Report the release page", messageId: `acc-${Date.now()}` }) });
say("55 | redelivery queued (different id, honest dedupe on messageId only)", dup.status === 202);

// wait for the worker to answer through the chat path
console.log("waiting for the worker's reply (30s)…");
await new Promise(r => setTimeout(r, 30_000));
const inboxJob = (await pool.query("select status from jobs where kind = 'inbox_message' order by created_at desc limit 1")).rows[0];
say("55 | inbox_message job completed", inboxJob?.status === "SUCCEEDED", `status=${inboxJob?.status}`);
const thread = (await pool.query("select role, left(content, 120) as c from messages where agent_id = $1 order by created_at desc limit 2", [seatId])).rows;
say("55 | the seat replied in its own thread", thread.some(m => m.role === "assistant"), thread.map(m => m.role).join(","));

// 56 — the push surface: vapid refusal names the env; subscribe validates
const vapid = await fetch(base + "/api/push/vapid");
const vapidJson = await vapid.json();
say("56 | vapid refusal names the env", vapid.status === 501 && (vapidJson.error ?? "").includes("PUSH_VAPID_PUBLIC_KEY"));
const sub = await fetch(base + "/api/push/subscribe", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ endpoint: "not-a-url" }) });
say("56 | bad subscription refused", sub.status === 400);

// manifest + sw served
const manifest = await fetch(base + "/manifest.webmanifest");
const sw = await fetch(base + "/sw.js");
const swText = await sw.text();
say("56 | manifest served", manifest.status === 200);
say("56 | sw has push handler and NO fetch handler", sw.status === 200 && swText.includes("push") && !swText.includes("addEventListener(\"fetch\""));

// skills importer: Claude SKILL.md through the real action
const skill = await post({ action: "importSkill", markdown: "---\nname: Claude shape\ndescription: from a SKILL.md\nallowed-tools: web_fetch, calc\n---\nFollow the release protocol." });
say("37/53b | Claude SKILL.md imports via the action", skill.status === 200, skill.j.error ?? "");

await pool.end();
console.log("— specs 55/56 drive complete —");
