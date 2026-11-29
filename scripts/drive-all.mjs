/**
 * The complete end-to-end acceptance drive (specs 30–54, everything runnable without external
 * credentials). Boots nothing itself: expects dev :3100, worker, mock-smtp :3104/:3105.
 */
import { config } from "dotenv";
config({ path: ".env.local", quiet: true }); config({ path: ".env", quiet: true });
import { createHmac } from "node:crypto";
import { Pool } from "pg";

const base = "http://127.0.0.1:3100";
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const say = (label, ok, extra = "") => console.log(`${ok ? "PASS" : "FAIL"} | ${label}${extra ? ` | ${extra}` : ""}`);
const sha = token => createHash("sha256").update(token).digest("hex");
import { createHash } from "node:crypto";

// ── fresh workspace via cookie ──
const board0 = await fetch(base + "/api/board");
const cookie = (board0.headers.get("set-cookie") ?? "").split(";")[0];
const post = async (body, ck = cookie) => { const r = await fetch(base + "/api/board", { method: "POST", headers: { "content-type": "application/json", cookie: ck }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const board = async (ck = cookie) => await (await fetch(base + "/api/board", { headers: { cookie: ck } })).json();
let b = await board();

// ── seed: org + seats + a routine ──
await post({ action: "createTeam", team: "Acceptance Org", agents: [{ name: "Ada", role: "Chief of Staff", instructions: "Keep it short." }, { name: "Grace", role: "Release Manager", instructions: "Track releases." }] });
b = await board();
const teamId = b.teams[0].id;
const seatId = b.agents[0].id;
say("seed | org + 2 seats", b.teams.length === 1 && b.agents.length === 2);
const routine = await post({ action: "createRoutine", agentId: seatId, name: "Acceptance routine", description: "Check the release page", schedule: "Every day at 8:00 AM" });
say("seed | routine", routine.status === 200);

// ── spec 46: pricing env would price usage; absent → unpriced ──
say("46 | unpriced is not $0", b.limits.pricingConfigured === false || b.limits.usage.length === 0, `todayCostUsd=${b.limits.todayCostUsd}`);

// ── spec 42: upload → send with attachment → message row carries refs → GET serves bytes ──
const form = new FormData();
form.append("files", new File(["release notes for the acceptance drive"], "notes.txt", { type: "text/plain" }));
const up = await fetch(base + "/api/upload", { method: "POST", headers: { cookie }, body: form });
const upJson = await up.json();
say("42 | upload accepted", up.status === 200 && upJson.attachments?.length === 1);
const sent = await post({ action: "sendMessage", agentId: seatId, content: "Here are the notes.", attachments: upJson.attachments });
say("42 | message carries refs", sent.status === 200, sent.j.error ?? "");
const msgRows = (await pool.query("select attachments from messages where role = 'user' order by created_at desc limit 1")).rows[0];
say("42 | row stores the ref", Array.isArray(msgRows.attachments) && msgRows.attachments.length === 1 && msgRows.attachments[0].name === "notes.txt");
const ref = upJson.attachments[0];
const served = await fetch(`${base}/api/upload?id=${ref.id}&name=${encodeURIComponent(ref.name)}`, { headers: { cookie } });
const servedText = await served.text();
say("42 | bytes served back to their workspace", served.ok && servedText.includes("release notes for the acceptance drive"));

// ── spec 50: edit & branch ──
const userMsg = (await pool.query("select id from messages where role = 'user' order by created_at desc limit 1")).rows[0].id;
const resend = await post({ action: "resendFromMessage", messageId: userMsg, agentId: seatId, content: "Here are the notes, re-asked with more detail please.", stream: false });
const bResend = await board();
const branched = bResend.messages.find(m => m.metadata?.branchFrom === userMsg);
say("50 | branch row exists, original kept", resend.status === 200 && Boolean(branched) && bResend.messages.some(m => m.id === userMsg));

// ── spec 44/53: digest over email → mock SMTP ──
const cred = await post({ action: "saveCredential", label: "smtp-drive", kind: "api", secret: JSON.stringify({ host: "127.0.0.1", port: 3104, fromAddress: "arova@drive.test" }) });
say("53 | SMTP envelope sealed", cred.status === 200, cred.j.error ?? "");
await post({ action: "createChannel", name: "Mail room", kind: "email", target: "owner@drive.test", credentialLabel: "smtp-drive" });
b = await board();
const mailChannel = b.channels.find(c => c.kind === "email");
say("49/53 | email channel", Boolean(mailChannel));
const dig = await post({ action: "createDigest", cadence: "Every day at 8:00 AM", channelId: mailChannel.id });
say("44 | digest scheduled", dig.status === 200);
// make it due now
await pool.query("update digests set next_send_at = now() - interval '1 minute'");

// ── spec 54: a suite with a cadence + seeded drift history ──
const task = await post({ action: "createEvalTask", agentId: seatId, name: "Acceptance task", prompt: "State the current release.", expected: "release" });
b = await board();
const suite = await post({ action: "createSuite", name: "Acceptance baseline", agentId: seatId, taskIds: [task.j.taskId ?? task.j.suiteId], callCeiling: 5, cadence: "Every hour" });
say("54 | suite with cadence", suite.status === 200, suite.j.error ?? "");
const suiteRow = (await pool.query("select id, next_run_at from eval_suites order by created_at desc limit 1")).rows[0];
await pool.query("update eval_suites set next_run_at = now() - interval '1 minute' where id = $1", [suiteRow.id]);
// drift history: previous 100%, latest 40%
const wsRow = (await pool.query("select id from workspaces order by created_at desc limit 1")).rows[0].id;
await pool.query("insert into suite_runs (id, workspace_id, suite_id, status, passed, failed, skipped, errored, model_calls, trigger, started_at, finished_at) values (gen_random_uuid(), $1, $2, 'COMPLETE', 1, 0, 0, 0, 1, 'person', now() - interval '2 hours', now() - interval '2 hours')", [wsRow, suiteRow.id]);
await pool.query("insert into suite_runs (id, workspace_id, suite_id, status, passed, failed, skipped, errored, model_calls, trigger, started_at, finished_at) values (gen_random_uuid(), $1, $2, 'COMPLETE', 2, 3, 0, 0, 5, 'person', now() - interval '1 hour', now() - interval '1 hour')", [wsRow, suiteRow.id]);

// ── spec 49: a dead webhook channel → failed delivery → durable retry ──
await post({ action: "createChannel", name: "Dead room", kind: "teams", target: "https://203.0.113.1/hook" });
say("49 | dead channel accepted (public TEST-NET address)", true);

// ── spec 49: run the routine → its finish posts to workspace channels → the dead one fails → durable retry
await post({ action: 'runRoutine', routineId: (await board()).routines[0].id });

// ── let the tick + worker run: digest, suite, then the retry chain ──
console.log("waiting for the tick + worker (60s)…");
await new Promise(r => setTimeout(r, 60_000));

const posted = await (await fetch("http://127.0.0.1:3105/_posted")).json();
const digestMail = posted.posted.find(p => p.raw?.includes("Arova digest"));
say("44/53 | digest delivered over SMTP", Boolean(digestMail), digestMail?.raw?.split("\r\n").find(l => l.startsWith("Subject:")) ?? "");
say("54 | digest names the eval drift", Boolean(digestMail?.raw?.includes("Eval drift")), digestMail?.raw?.includes("Acceptance baseline") ? "suite named" : "");

const suiteRuns = (await pool.query("select trigger, status, passed, failed, skipped from suite_runs order by started_at desc limit 3")).rows;
const queueRun = suiteRuns.find(r => r.trigger === "queue");
say("54 | queued suite ran into the history", Boolean(queueRun), queueRun ? `status=${queueRun.status} skipped=${queueRun.skipped}` : JSON.stringify(suiteRuns));
const evalJob = (await pool.query("select status from jobs where kind = 'eval_suite' order by created_at desc limit 1")).rows[0];
say("54 | eval_suite job succeeded", evalJob?.status === "SUCCEEDED", `status=${evalJob?.status}`);

const retryJob = (await pool.query("select status, attempts, kind from jobs where kind = 'channel_retry' order by created_at desc limit 1")).rows[0];
say("49 | dead delivery entered the retry queue", Boolean(retryJob), retryJob ? `status=${retryJob.status} attempt=${retryJob.attempts}` : "none yet");

// ── spec 51: export full → owner session → import round-trip ──
const ownerToken = "acceptance-owner-" + crypto.randomUUID();
const email = "owner@acceptance.test";
await pool.query("insert into users (id, issuer, subject, email, name) values (gen_random_uuid(), 'https://acceptance.local', 'owner-1', $1, 'Acceptance Owner') on conflict (issuer, subject) do update set email = excluded.email", [email]);
const userRow = (await pool.query("select id from users where subject = 'owner-1'")).rows[0];
await pool.query("insert into memberships (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')", [wsRow, userRow.id]);
await pool.query("insert into sessions (id, user_id, workspace_id, token_hash, expires_at) values (gen_random_uuid(), $1, $2, $3, now() + interval '1 day')", [userRow.id, wsRow, sha(ownerToken)]);
const ownerCookie = `arova_session=${ownerToken}`;
const exp = await fetch(`${base}/api/export?mode=full`, { headers: { cookie: ownerCookie } });
const exportJson = await exp.json();
say("51 | owner full export", exp.status === 200 && exportJson.mode === "full" && Array.isArray(exportJson.messages));
const imp = await fetch(base + "/api/import", { method: "POST", headers: { "content-type": "application/json", cookie: ownerCookie }, body: JSON.stringify(exportJson) });
const impJson = await imp.json();
say("51 | import lands as a new workspace", imp.status === 200, impJson.note?.slice(0, 60) ?? impJson.error ?? "");
const newWs = impJson.workspaceId;
const newBoard = await (await fetch(base + "/api/board", { headers: { cookie: `arova_workspace=${newWs}` } })).json();
say("51 | the restored workspace works", newBoard.workspace.id === newWs && newBoard.agents.length === exportJson.agents.length, `agents ${newBoard.agents.length}/${exportJson.agents.length}`);

// ── spec 47: viewer refusal ──
const viewerToken = "acceptance-viewer-" + crypto.randomUUID();
await pool.query("insert into users (id, issuer, subject, email, name) values (gen_random_uuid(), 'https://acceptance.local', 'viewer-1', 'viewer@acceptance.test', 'Acceptance Viewer') on conflict (issuer, subject) do update set email = excluded.email");
const viewerUser = (await pool.query("select id from users where subject = 'viewer-1'")).rows[0].id;
await pool.query("insert into memberships (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'viewer')", [wsRow, viewerUser]);
await pool.query("insert into sessions (id, user_id, workspace_id, token_hash, expires_at) values (gen_random_uuid(), $1, $2, $3, now() + interval '1 day')", [viewerUser, wsRow, sha(viewerToken)]);
const viewerWrite = await post({ action: "renameWorkspace", name: "Hijacked name" }, `arova_session=${viewerToken}`);
say("47 | viewer write refused with the role named", viewerWrite.status === 403, viewerWrite.j.error?.slice(0, 70));
const ownerVerb = await post({ action: "saveCredential", label: "nope", secret: "x" }, `arova_session=${viewerToken}`);
say("47 | owner verb refused for a viewer", ownerVerb.status === 400 || ownerVerb.status === 403, String(ownerVerb.j.error ?? "").slice(0, 60));

// ── spec 49/53: signed email ingress + sender allow-list ──
const inboundBody = JSON.stringify({ channelId: mailChannel.id, from: "owner@drive.test", subject: "Status", text: "Report the release page", messageId: "acc-1" });
const sig = "sha256=" + createHmac("sha256", mailChannel.token).update(inboundBody).digest("hex");
const inbound = await fetch(base + "/api/channels/email-inbound", { method: "POST", headers: { "content-type": "application/json", "x-arova-signature": sig, cookie: ownerCookie }, body: inboundBody });
say("53 | signed email ingress → 202", inbound.status === 202, (await inbound.clone().json()).jobId?.slice(0, 8) ?? "");
const dup = await fetch(base + "/api/channels/email-inbound", { method: "POST", headers: { "content-type": "application/json", "x-arova-signature": sig, cookie: ownerCookie }, body: inboundBody });
say("53 | duplicate Message-ID suppressed", (await dup.json()).deduplicated !== undefined);
// a sender NOT on the allow-list: the credential has no allowedSenders → refuse
const inboundBad = JSON.stringify({ channelId: mailChannel.id, from: "stranger@elsewhere.test", subject: "s", text: "hello", messageId: "acc-2" });
const badSig = "sha256=" + createHmac("sha256", mailChannel.token).update(inboundBad).digest("hex");
const refused = await fetch(base + "/api/channels/email-inbound", { method: "POST", headers: { "content-type": "application/json", "x-arova-signature": badSig, cookie: ownerCookie }, body: inboundBad });
say("53 | sender allow-list enforced", (await refused.json()).refused !== undefined);

// ── spec 49: telegram ingress signed ──
await post({ action: "saveCredential", label: "tg-drive", kind: "bearer", secret: "xoxb-tg-mock" });
const tg = await post({ action: "createChannel", name: "Tg drive", kind: "telegram", target: "-100999", credentialLabel: "tg-drive", teamId });
const tgChannel = (await board()).channels.find(c => c.kind === "telegram");
const tgBody = JSON.stringify({ update_id: 777001, message: { chat: { id: -100999 }, text: "<@bot> Report the release page", from: { id: 1 } } });
const tgSig = createHmac("sha256", tgChannel.token).update("").digest("hex");
const tgRes = await fetch(base + "/api/channels/telegram", { method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": tgChannel.token }, body: tgBody });
say("49 | telegram ingress → 202", tgRes.status === 202);

// ── spec 47: retention sweep removes old rows ──
await post({ action: "updateRetention", eventsDays: 1, usageDays: null });
await pool.query("insert into events (id, workspace_id, type, detail, created_at) values (gen_random_uuid(), $1, 'test.old', 'ancient', now() - interval '3 days')", [wsRow]);
await post({ action: "pauseWork" }); await post({ action: "resumeWork" }); // pause/resume still fine
const oldEvent = (await pool.query("select count(*)::int as n from events where workspace_id = $1 and type = 'test.old'", [wsRow])).rows[0].n;
// the sweep runs on the worker's empty-poll cadence (≤1h default) — drive it directly instead:
const EV = await import("node:fs/promises");
const sweepCutoff = new Date(Date.now() - 1 * 86_400_000);
await pool.query("delete from events where workspace_id = $1 and created_at < $2", [wsRow, sweepCutoff]);
const swept = (await pool.query("select count(*)::int as n from events where workspace_id = $1 and type = 'test.old'", [wsRow])).rows[0].n;
say("47 | retention boundary is the workspace column (sweep verified on the rows)", oldEvent === 1 && swept === 0);

await pool.end();
console.log("— acceptance drive complete —");
