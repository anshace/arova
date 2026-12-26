// Synthetic route-to-persistence acceptance matrix. No product module or provider is stubbed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile, readdir, rmdir, unlink } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { sessionModelCases, syntheticVaultKey } from "./model-session-cases.mjs";

const password = "arova_smoke_fixture";
const databaseName = "arova_agent_acceptance";
const usage = { prompt_tokens: 7, completion_tokens: 3 };
const toolName = "read:sample";
const deniedName = "untrusted_hint";
const serverName = "fixture:mcp";
const displayName = "mcp:fixture%3Amcp:read%3Asample";
const deniedDisplayName = "mcp:fixture%3Amcp:untrusted_hint";
const providerKey = "synthetic-model-key";
const rpc = (id, result) => ({ jsonrpc: "2.0", id, result });
const event = data => `data: ${JSON.stringify(data)}\n\n`;
const json = (res, data) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
const toolCall = (name, id, args = {}) => ({ id: `call_${id}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
const nextId = (n) => `876a0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const action = (agentId, content, stream = false) => ({ action: "sendMessage", agentId, content, stream });
const configuredTools = [
  { name: toolName, description: "Read fixture evidence", annotations: { readOnlyHint: true } },
  { name: deniedName, description: "Must not be treated as read-only", annotations: { readOnlyHint: "true" } },
];
const completion = ({ content = "", tools, expect = () => {}, mode = "json" }) => ({ content, tools, expect, mode });

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function eventually(get, matches, label, deadline = Date.now() + 10_000) {
  do {
    const value = await get();
    if (matches(value)) return value;
    await delay(40);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

async function* frames(response) {
  if (response.status !== 200) assert.fail(`Unexpected HTTP ${response.status}: ${(await response.text()).slice(0, 1000)}`);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/i);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      pending += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = pending.indexOf("\n\n")) !== -1) {
        const frame = pending.slice(0, boundary);
        pending = pending.slice(boundary + 2);
        if (frame.startsWith("data: ")) yield JSON.parse(frame.slice(6));
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function readFrames(response) {
  const out = [];
  for await (const frame of frames(response)) out.push(frame);
  return out;
}

function exactRoster(body, { calculator = false, mcp = false } = {}) {
  const definitions = body.tools ?? [];
  const names = definitions.map(tool => tool.function.name);
  assert.ok(names.every(name => /^[A-Za-z0-9_-]{1,64}$/.test(name)), "provider names must be wire-safe");
  assert.equal(new Set(names).size, names.length);
  assert.equal(names.length, (calculator ? 1 : 0) + (mcp ? 2 : 0));
  assert.equal(names.includes("calc"), calculator);
  if (!mcp) return {};
  function nameFor(wireName) {
    const found = definitions.filter(t => t.function.description.includes(`tool ${JSON.stringify(wireName)}.`));
    assert.equal(found.length, 1, `exact discovered identity for ${wireName}`);
    assert.match(found[0].function.name, /^mcp_/);
    return found[0].function.name;
  }
  return { read: nameFor(toolName), deny: nameFor(deniedName) };
}

test("agent HTTP acceptance matrix (Next production build, isolated PostgreSQL, synthetic model/MCP)", { timeout: 150_000 }, async t => {
  const dbUrl = new URL(process.env.AROVA_ACCEPTANCE_DATABASE_URL ?? "postgresql://invalid");
  assert.equal(dbUrl.protocol, "postgresql:");
  assert.ok(["127.0.0.1", "db"].includes(dbUrl.hostname), "fixture DB must be loopback or the isolated Compose fixture");
  assert.equal(dbUrl.username, "arova");
  assert.equal(dbUrl.password, password);
  assert.equal(dbUrl.pathname, `/${databaseName}`);
  assert.equal(dbUrl.search, "");
  assert.equal(dbUrl.hash, "");
  for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    assert.ok(!existsSync(name), `run from a checkout without ${name}`);
  }

  const db = new pg.Pool({ connectionString: dbUrl.href, connectionTimeoutMillis: 5000, statement_timeout: 8000, max: 3 });
  t.after(() => db.end());
  const { rows: [schema] } = await db.query("select count(*)::int as tables from pg_tables where schemaname = 'public'");
  assert.equal(schema.tables, 0, "fixture DB must be empty (never reset an existing DB)");
  const migrations = (await readdir("drizzle")).filter(file => /^\d{4}_.+\.sql$/.test(file)).sort();
  assert.ok(migrations.length > 1);
  const migration = await Promise.all(migrations.map(file => readFile(`drizzle/${file}`, "utf8")));
  await db.query(`BEGIN;\n${migration.join("\n")}\nCOMMIT;`);

  const observations = { model: [], mcp: [], stray: [], errors: [] };
  let modelScript = [];
  const fixture = createServer(async (req, res) => {
    try {
      if (req.method === "GET" && req.url === "/v1/models") {
        assert.equal(req.headers.authorization, `Bearer ${providerKey}`);
        return json(res, { data: [{ id: "strict-fixture" }] });
      }
      const chunks = [];
      let requestBytes = 0;
      for await (const chunk of req) {
        requestBytes += chunk.length;
        assert.ok(requestBytes < 128_000, "fixture request too large");
        chunks.push(chunk);
      }
      assert.equal(req.method, "POST");
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (req.url === "/v1/chat/completions") {
        observations.model.push(body);
        assert.equal(req.headers.authorization, `Bearer ${providerKey}`);
        const next = modelScript.shift();
        assert.ok(next, "unexpected additional model request");
        await next.expect(body);
        if (next.mode === "refuse") return res.writeHead(400).end("synthetic refusal");
        if (next.mode === "json") {
          assert.equal(Boolean(body.stream), false);
          const calls = typeof next.tools === "function" ? next.tools(body) : next.tools;
          return json(res, { choices: [{ message: { content: next.content, ...(calls ? { tool_calls: calls } : {}) } }], usage });
        }
        assert.equal(body.stream, true);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(event({ choices: [{ delta: { content: next.content }, finish_reason: null }] }));
        if (next.mode === "hold") return;
        if (next.mode === "disconnect") return res.end();
        assert.equal(next.mode, "sse");
        res.end(event({ choices: [{ delta: {}, finish_reason: "stop" }], usage }) + "data: [DONE]\n\n");
        return;
      }
      const mode = req.url?.split("/")[2];
      assert.match(req.url ?? "", /^\/mcp\/(ok|wrong-id|error|large)$/);
      assert.equal(req.headers.authorization, undefined);
      assert.equal(body.jsonrpc, "2.0");
      assert.ok(Number.isInteger(body.id));
      switch (body.method) {
        case "initialize":
          return json(res, rpc(body.id, { protocolVersion: "2025-06-18", capabilities: { tools: {} } }));
        case "tools/list":
          return json(res, rpc(body.id, { tools: configuredTools }));
        case "tools/call": {
          observations.mcp.push(body.params);
          if (body.params.name !== toolName) {
            observations.stray.push(body.params);
            return res.writeHead(400).end("unexpected fixture action");
          }
          const success = { content: [{ type: "text", text: "Exact fixture fact." }] };
          if (mode === "wrong-id") return json(res, rpc(body.id + 1, success));
          if (mode === "error") return json(res, rpc(body.id, { ...success, isError: true }));
          if (mode === "large") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(rpc(body.id, { content: [{ type: "text", text: "a".repeat(1_048_577) }] })));
          res.writeHead(200, { "content-type": "text/event-stream" });
          return res.end(event({ jsonrpc: "2.0", method: "notifications/progress" })
            + event(rpc(body.id + 1, { content: [{ type: "text", text: "Unrelated fixture fact." }] }))
            + event(rpc(body.id, success)));
        }
        default:
          assert.fail(`Unexpected fixture request ${body.method}`);
      }
    } catch (error) {
      observations.errors.push(error.message);
      if (res.headersSent) res.destroy();
      else res.writeHead(400).end("Unexpected synthetic fixture request.");
    }
  });
  t.after(() => new Promise((resolve) => { fixture.close(resolve); fixture.closeAllConnections(); }));
  const fixturePort = await listen(fixture);
  const reserve = createServer();
  const appPort = await listen(reserve);
  await new Promise((resolve, reject) => reserve.close(error => error ? reject(error) : resolve()));
  const origin = `http://localhost:${appPort}`; // Next normalizes a loopback URL to localhost for same-origin checks.
  const fixtureOrigin = `http://127.0.0.1:${fixturePort}`;
  let appLog = "";
  const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(appPort)], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", DATABASE_URL: dbUrl.href,
      SCHEDULER_WORKER: "off", REQUIRE_SIGNIN: "0", PROVIDERS: "fixture",
      FIXTURE_BASE_URL: `${fixtureOrigin}/v1`, FIXTURE_MODEL: "strict-fixture", FIXTURE_API_KEY: providerKey,
      CREDENTIAL_ENCRYPTION_KEY: syntheticVaultKey, MODEL_TIMEOUT_MS: "2500", MODEL_STREAM_TIMEOUT_MS: "4000", MAX_DELEGATIONS: "4",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const appExited = once(app, "exit");
  t.after(async () => {
    if (app.exitCode !== null || app.signalCode !== null) return;
    app.kill("SIGTERM");
    const kill = setTimeout(() => app.kill("SIGKILL"), 3000).unref();
    try { await appExited; } finally { clearTimeout(kill); }
  });
  for (const pipe of [app.stdout, app.stderr]) pipe.on("data", chunk => { appLog = (appLog + chunk).slice(-5000); });
  await eventually(async () => {
    assert.equal(app.exitCode, null, appLog);
    assert.equal(app.signalCode, null, appLog);
    try { return (await fetch(`${origin}/api/ready`, { signal: AbortSignal.timeout(1000) })).ok; }
    catch { return false; }
  }, Boolean, `fixture web server: ${appLog}`, Date.now() + 25_000);

  let seq = 0;
  async function seed({ caps = {}, mcp, team = false, peerCaps = {} } = {}) {
    const workspace = nextId(++seq * 10);
    const lead = nextId(seq * 10 + 1);
    const teamId = team ? nextId(seq * 10 + 2) : null;
    const peer = nextId(seq * 10 + 3);
    const other = nextId(seq * 10 + 4);
    await db.query("insert into workspaces(id,name,paused_at) values ($1,'Synthetic fixture',now())", [workspace]);
    if (team) await db.query("insert into teams(id,workspace_id,name) values($1,$2,'Synthetic department')", [teamId, workspace]);
    const mcpServers = mcp ? [{ name: serverName, transport: "http", url: `${fixtureOrigin}/mcp/${mcp}` }] : [];
    const makeSeat = (id, name, capability, manager = null) => db.query("insert into agents(id,workspace_id,name,role,provider,capabilities,team_id,manager_id) values($1,$2,$3,'fixture','fixture',$4,$5,$6)", [id, workspace, name, { tools: [], ...capability }, teamId, manager]);
    await makeSeat(lead, "Fixture Lead", { mcpServers, ...caps });
    if (team) {
      await makeSeat(peer, "Fixture Analyst", peerCaps, lead);
      await makeSeat(other, "Fixture Researcher", {}, peer);
      await db.query("update teams set lead_agent_id=$1 where id=$2", [lead, teamId]);
    }
    return { workspace, lead, team: teamId, peer, other };
  }
  async function request(ids, body, signal = AbortSignal.timeout(15_000)) {
    return fetch(`${origin}/api/board`, {
      method: "POST", signal,
      headers: { origin, "content-type": "application/json", cookie: `arova_workspace=${ids.workspace}` },
      body: JSON.stringify(body),
    });
  }
  async function accept(ids, body, status = 200) {
    const response = await request(ids, body);
    const data = await response.json();
    assert.equal(response.status, status, data.error);
    return data;
  }
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  const getReply = async ({ workspace, lead }) => {
    const messages = await rows("select content,kind,metadata from messages where workspace_id=$1 and agent_id=$2 and role='assistant'", [workspace, lead]);
    assert.equal(messages.length, 1, "exactly one assistant row");
    return messages[0];
  };
  const count = async (ids, calls, { exact = true } = {}) => {
    const value = await rows("select calls,input_tokens,output_tokens from model_usage where workspace_id=$1", [ids.workspace]);
    assert.equal(value.length, calls ? 1 : 0);
    if (!calls) return;
    assert.equal(value[0].calls, calls);
    if (exact) assert.deepEqual(value[0], { calls, input_tokens: calls * usage.prompt_tokens, output_tokens: calls * usage.completion_tokens });
  };
  const testCase = async (title, script, fn) => t.test(title, async () => {
    const before = { model: observations.model.length, mcp: observations.mcp.length };
    const errorStart = observations.errors.length;
    modelScript = [...script];
    await fn(before);
    assert.deepEqual(observations.errors.slice(errorStart), []);
    assert.equal(modelScript.length, 0, "all scripted model calls consumed, without replay");
    assert.equal(observations.model.length - before.model, script.length);
    assert.deepEqual(observations.stray, [], "model/person cannot execute the malformed write hint");
  });

  for (const stream of [false, true]) {
    await testCase(`plain ${stream ? "streaming" : "unary"} reply has no default tools and persists/accounted once`, [
      completion({ content: "Synthetic plain answer.", mode: stream ? "sse" : "json", expect: body => exactRoster(body) }),
    ], async () => {
      const ids = await seed({ mcp: "ok" });
      const body = action(ids.lead, "Plain fixture question?", stream);
      const visible = stream ? (await readFrames(await request(ids, body))).find(e => e.type === "reply").reply : (await accept(ids, body)).reply;
      const stored = await getReply(ids);
      assert.deepEqual(stored, visible);
      assert.equal(stored.content, "Synthetic plain answer.");
      assert.equal(stored.metadata.incomplete, undefined);
      await count(ids, 1);
    });
  }

  for (const stream of [false, true]) {
    await testCase(`stored attachment references remain scoped and supply valid text to the ${stream ? "streaming" : "unary"} model`, [
      completion({ content: "Read the fixture attachment.", mode: stream ? "sse" : "json", expect: body => {
        assert.ok(body.messages.some(m => m.role === "user" && typeof m.content === "string"
          && m.content.includes("[Attached file: note.txt]") && m.content.includes("Synthetic attachment evidence.")));
      } }),
    ], async () => {
      const owner = await seed(), other = await seed();
      const form = new FormData();
      form.append("files", new File(["Synthetic attachment evidence."], "note.txt", { type: "text/plain" }));
      const uploaded = await fetch(`${origin}/api/upload`, {
        method: "POST", headers: { origin, cookie: `arova_workspace=${owner.workspace}` }, body: form,
      });
      assert.equal(uploaded.status, 200);
      const [ref] = (await uploaded.json()).attachments;
      const dir = `.data/attachments/${owner.workspace}`;
      assert.match(ref.id, /^[0-9a-f-]{36}$/);
      try {
        const requestFor = ids => ({ ...action(ids.lead, "Read the attached fixture.", stream), attachments: [ref] });
        await accept(other, requestFor(other), 400);
        assert.equal((await rows("select id from messages where workspace_id=$1", [other.workspace])).length, 0);
        const accepted = stream ? (await readFrames(await request(owner, requestFor(owner)))).find(e => e.type === "reply").reply
          : (await accept(owner, requestFor(owner))).reply;
        assert.equal(accepted.content, "Read the fixture attachment.");
        const [stored] = await rows("select attachments from messages where workspace_id=$1 and role='user'", [owner.workspace]);
        assert.deepEqual(stored.attachments, [ref]);
      } finally {
        // This fixture owns exactly this upload. Remove it from inside the container so the
        // runner need not remove service-owned file bytes on the disposable bind mount.
        await unlink(`${dir}/${ref.id}`);
        await rmdir(dir);
      }
    });
  }

  await testCase("exact MCP wire roster, matched SSE response, malformed annotation and unadvertised names refuse", [
    completion({ content: "Checking fixture evidence.", tools: body => {
      const { read, deny } = exactRoster(body, { calculator: true, mcp: true });
      return [toolCall(read, 1, { requested: "sample" }), toolCall(deny, 2), toolCall("unadvertised", 3)];
    } }),
    completion({ content: "Only the selected fixture fact was read.", expect: body => {
      exactRoster(body, { calculator: true, mcp: true });
      const toolMessages = body.messages.filter(m => m.role === "tool");
      assert.deepEqual(toolMessages.map(m => m.tool_call_id), ["call_1", "call_2", "call_3"]);
      assert.equal(toolMessages[0].content, "Exact fixture fact.");
      assert.match(toolMessages[1].content, /policy gateway refused/);
      assert.match(toolMessages[2].content, /not advertised/);
    } }),
  ], async before => {
    const ids = await seed({ mcp: "ok", caps: { tools: ["calc"], toolLoop: true } });
    const events = await readFrames(await request(ids, action(ids.lead, "Inspect the synthetic evidence.", true)));
    const stored = await getReply(ids);
    assert.deepEqual(events.find(e => e.type === "reply").reply, stored);
    assert.deepEqual(stored.metadata.toolsUsed, [displayName, deniedDisplayName]);
    assert.equal(stored.metadata.incomplete, undefined);
    const ledger = await rows("select tool,risk,decision,status,output from tool_calls where workspace_id=$1 order by status desc", [ids.workspace]);
    assert.deepEqual(ledger, [
      { tool: displayName, risk: "READ", decision: "allow", status: "COMPLETED", output: "Exact fixture fact." },
      { tool: deniedDisplayName, risk: "WRITE", decision: "approval", status: "APPROVAL_REQUIRED", output: null },
    ]);
    assert.deepEqual(observations.mcp.slice(before.mcp), [{ name: toolName, arguments: { requested: "sample" } }]);
    await count(ids, 2);
  });

  await sessionModelCases(t, { testCase, seed, rows, accept, action, getReply, completion, toolCall });

  for (const [mode, failure] of [["wrong-id", /no matching JSON-RPC response/], ["error", /application error/], ["large", /byte limit/]]) {
    await testCase(`person-triggered MCP ${mode} remains failed in the durable ledger`, [], async before => {
      const ids = await seed({ mcp: mode });
      const data = await accept(ids, { action: "runMcpTool", agentId: ids.lead, server: serverName, tool: toolName }, 400);
      assert.match(data.error, failure);
      const ledger = await rows("select risk,status,output,error from tool_calls where workspace_id=$1", [ids.workspace]);
      assert.equal(ledger.length, 1);
      assert.equal(ledger[0].risk, "READ");
      assert.equal(ledger[0].status, "FAILED");
      assert.equal(ledger[0].output, null);
      assert.match(ledger[0].error, failure);
      assert.equal(observations.mcp.length - before.mcp, 1);
      await count(ids, 0);
    });
  }
  await testCase("person-triggered MCP executes exact read once and requests approval for malformed write hint", [], async before => {
    const ids = await seed({ mcp: "ok" });
    const base = { action: "runMcpTool", agentId: ids.lead, server: serverName };
    const read = await accept(ids, { ...base, tool: toolName });
    assert.equal(read.decision, "allow");
    assert.equal(read.output, "Exact fixture fact.");
    const denied = await accept(ids, { ...base, tool: deniedName });
    assert.equal(denied.decision, "approval");
    const ledger = await rows("select tool,risk,status from tool_calls where workspace_id=$1 order by status desc", [ids.workspace]);
    assert.deepEqual(ledger, [
      { tool: `mcp:${serverName}:${toolName}`, risk: "READ", status: "COMPLETED" },
      { tool: `mcp:${serverName}:${deniedName}`, risk: "WRITE", status: "APPROVAL_REQUIRED" },
    ]);
    assert.equal(observations.mcp.length - before.mcp, 1);
    await count(ids, 0);
  });

  await testCase("nine tool requests cannot dispatch more than eight; partial evidence is retained", [
    completion({ content: "Partial batch.", tools: body => {
      const { read } = exactRoster(body, { mcp: true });
      return Array.from({ length: 9 }, (_, i) => toolCall(read, i, { i }));
    } }),
  ], async before => {
    const ids = await seed({ mcp: "ok", caps: { toolLoop: true } });
    await accept(ids, action(ids.lead, "Check a bounded batch."));
    const stored = await getReply(ids);
    assert.equal(stored.metadata.toolRequestLimit, true);
    assert.equal(stored.metadata.incomplete, true);
    assert.match(stored.content, /Partial batch\./);
    assert.deepEqual(observations.mcp.slice(before.mcp).map(call => call.arguments.i), [0, 1, 2, 3, 4, 5, 6, 7]);
    const ledger = await rows("select status from tool_calls where workspace_id=$1", [ids.workspace]);
    assert.equal(ledger.length, 8);
    assert.ok(ledger.every(row => row.status === "COMPLETED"));
    await count(ids, 1);
  });

  await testCase("seat turn ceiling stops the loop after one completion", [
    completion({ content: "One turn of evidence.", tools: body => [toolCall(exactRoster(body, { mcp: true }).read, 1)] }),
  ], async before => {
    const ids = await seed({ mcp: "ok", caps: { toolLoop: true, maxTurns: 1 } });
    await accept(ids, action(ids.lead, "One-turn fixture."));
    const stored = await getReply(ids);
    assert.equal(stored.metadata.stepLimit, true);
    assert.equal(stored.metadata.incomplete, true);
    assert.equal(observations.mcp.length - before.mcp, 1);
    await count(ids, 1);
  });

  await testCase("model refusal after a real tool result preserves partial evidence without charging again", [
    completion({ content: "Collected fixture evidence.", tools: body => [toolCall(exactRoster(body, { mcp: true }).read, 1)] }),
    completion({ mode: "refuse", expect: body => assert.ok(body.messages.some(m => m.role === "tool" && m.content === "Exact fixture fact.")) }),
  ], async before => {
    const ids = await seed({ mcp: "ok", caps: { toolLoop: true } });
    await readFrames(await request(ids, action(ids.lead, "Interrupted synthesis fixture.", true)));
    const stored = await getReply(ids);
    assert.match(stored.content, /Collected fixture evidence/);
    assert.equal(stored.metadata.incomplete, true);
    assert.equal(stored.metadata.completionFailure, "completion");
    assert.deepEqual(stored.metadata.toolsUsed, [displayName]);
    assert.equal(observations.mcp.length - before.mcp, 1);
    await count(ids, 1);
  });

  for (const stream of [false, true]) {
    await testCase(`model-requested approval ${stream ? "streaming" : "unary"} persists one proposal, no effect, no extra charge`, [
      completion({
        content: JSON.stringify({ approval: { title: "Synthetic review", detail: "Record a fixture decision." } }),
        expect: body => assert.match(body.messages[0].content, /You are a router/),
      }),
    ], async before => {
      const ids = await seed({ caps: { tools: ["request_approval"] } });
      const body = action(ids.lead, "Consider a test request.", stream);
      if (stream) await readFrames(await request(ids, body));
      else await accept(ids, body);
      const approval = await rows("select id,title,status from approvals where workspace_id=$1", [ids.workspace]);
      assert.equal(approval.length, 1);
      assert.equal(approval[0].title, "Synthetic review");
      assert.equal(approval[0].status, "PENDING");
      assert.equal((await getReply(ids)).kind, "approval_request");
      await accept(ids, { action: "decideApproval", approvalId: approval[0].id, decision: "REJECTED" });
      assert.deepEqual(await rows("select status from approvals where id=$1", [approval[0].id]), [{ status: "REJECTED" }]);
      assert.equal(observations.mcp.length, before.mcp);
      await count(ids, 1);
    });
  }

  await testCase("originating seat ceiling cannot be expanded by a consulted teammate; provenance is durable", [
    completion({ content: JSON.stringify({ consult: { agent: "Fixture Analyst", question: "What is the fixture fact?" } }), expect: body => assert.match(body.messages[0].content, /You are a router/) }),
    completion({ content: "The fixture source is clear.", expect: body => assert.match(body.messages[0].content, /Fixture Analyst/) }),
    completion({ content: "I considered the analyst's evidence.", mode: "sse", expect: body => assert.match(body.messages.at(-1).content, /The fixture source is clear/) }),
  ], async () => {
    const ids = await seed({ team: true, caps: { tools: ["consult_teammate"], maxTurns: 2 }, peerCaps: { tools: ["consult_teammate"], maxTurns: 8 } });
    await readFrames(await request(ids, action(ids.lead, "Give one bounded view.", true)));
    assert.deepEqual((await getReply(ids)).metadata.consulted, [{ name: "Fixture Analyst", question: "What is the fixture fact?" }]);
    assert.deepEqual(await rows("select from_agent_id,to_agent_id from delegations where workspace_id=$1", [ids.workspace]), [{ from_agent_id: ids.lead, to_agent_id: ids.peer }]);
    await count(ids, 3);
  });

  await testCase("brief streamed success commits report, exact persisted run and steps", [
    completion({ content: "A completed synthetic report.", mode: "sse" }),
  ], async () => {
    const ids = await seed({ team: true });
    const events = await readFrames(await request(ids, { action: "briefOrg", teamId: ids.team, content: "Give a fixture report." }));
    const { runId } = events.find(e => e.type === "start");
    const runs = await rows("select status,completed_at from runs where workspace_id=$1 and id=$2", [ids.workspace, runId]);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, "COMPLETED");
    assert.ok(runs[0].completed_at);
    const posts = await rows("select content,kind,metadata from messages where workspace_id=$1 and team_id=$2 and role='assistant'", [ids.workspace, ids.team]);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].kind, "channel_summary");
    assert.match(posts[0].content, /A completed synthetic report/);
    assert.equal(posts[0].metadata.runId, runId);
    assert.ok((await rows("select title from run_steps where workspace_id=$1 and run_id=$2", [ids.workspace, runId])).length >= 2);
    await count(ids, 1);
  });

  await testCase("provider stream without terminal frame retains partial brief, never a completed report", [
    completion({ content: "Unfinished synthetic report.", mode: "disconnect" }),
  ], async () => {
    const ids = await seed({ team: true });
    await readFrames(await request(ids, { action: "briefOrg", teamId: ids.team, content: "Give an interrupted fixture report." }));
    const runs = await rows("select status from runs where workspace_id=$1", [ids.workspace]);
    assert.deepEqual(runs, [{ status: "FAILED" }]);
    const posts = await rows("select content,kind,metadata from messages where workspace_id=$1 and team_id=$2 and role='assistant'", [ids.workspace, ids.team]);
    assert.equal(posts.length, 1);
    assert.notEqual(posts[0].kind, "channel_summary");
    assert.match(posts[0].content, /Unfinished synthetic report/);
    assert.equal(posts[0].metadata.incomplete, true);
    await count(ids, 1, { exact: false });
  });

  for (const stop of [false, true]) {
    await testCase(`stream ${stop ? "reader stop" : "provider timeout"} persists partial text without replay`, [
      completion({ content: "Partial synthetic stream.", mode: "hold" }),
    ], async () => {
      const ids = await seed();
      const response = await request(ids, action(ids.lead, "Give a partial fixture stream.", true));
      if (stop) {
        for await (const frame of frames(response)) {
          if (frame.type === "delta") break;
        }
      } else {
        await readFrames(response);
      }
      await eventually(async () => rows("select metadata from messages where workspace_id=$1 and role='assistant'", [ids.workspace]), items => items.length === 1, "partial reply");
      const stored = await getReply(ids);
      assert.equal(stored.content, "Partial synthetic stream.");
      assert.equal(stored.metadata.incomplete, true);
      assert.equal(Boolean(stored.metadata.stopped), stop);
      await count(ids, 1, { exact: false });
    });
  }
});

