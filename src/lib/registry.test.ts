import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRegistry, searchRegistry, type RegistryStats } from "./registry.ts";
import { DEFAULT_CAPABILITIES, normaliseCapabilities, resolveTools } from "./tools.ts";

const agents = [
  { id: "a1", name: "Scout", role: "Researcher", status: "ACTIVE", teamId: "t1", managerId: null, provider: "auto", capabilities: { tools: ["calc", "web_fetch"], permissionMode: "default" } },
  { id: "a2", name: "Meridian", role: "Lead", status: "ACTIVE", teamId: "t1", managerId: null, provider: "dahl", capabilities: { tools: [], permissionMode: "plan" } },
  { id: "a3", name: "Bench", role: "Writer", status: "PAUSED", teamId: null, managerId: null, provider: "local", capabilities: null },
];
const teams = [{ id: "t1", name: "Studio" }];
const stats = new Map<string, RegistryStats>([
  ["a1", { lastRunAt: "2026-10-22T10:00:00.000Z", lastRunStatus: "FAILED", runCount: 2, pendingApprovals: 1, routineCount: 1 }],
  ["a2", { lastRunAt: "2026-10-21T10:00:00.000Z", lastRunStatus: "COMPLETED", runCount: 1, pendingApprovals: 1, routineCount: 0 }],
]);

test("the registry reports exact last run, counts and pending decisions", () => {
  const scout = buildRegistry(agents, teams, stats).find(r => r.id === "a1")!;
  assert.equal(scout.teamName, "Studio");
  assert.equal(scout.tools, 2);
  assert.equal(scout.lastRunStatus, "FAILED");
  assert.equal(scout.lastRunAt, "2026-10-22T10:00:00.000Z");
  assert.equal(scout.runCount, 2);
  assert.equal(scout.pendingApprovals, 1);
  assert.equal(scout.routineCount, 1);
});

test("an agent with no stats says zero/null but legacy absent capabilities use the actual defaults", () => {
  const bench = buildRegistry(agents, teams, stats).find(r => r.id === "a3")!;
  assert.equal(bench.lastRunAt, null);
  assert.equal(bench.runCount, 0);
  assert.equal(bench.permissionMode, "default");
  assert.equal(bench.tools, DEFAULT_CAPABILITIES.tools.length);
});

test("active seats sort before paused ones, then by name", () => {
  assert.deepEqual(buildRegistry(agents, teams, stats).map(r => r.name), ["Meridian", "Scout", "Bench"]);
});

test("search covers name, role, team, status and provider", () => {
  const rows = buildRegistry(agents, teams, stats);
  assert.deepEqual(searchRegistry(rows, "studio").map(r => r.name), ["Meridian", "Scout"]);
  assert.deepEqual(searchRegistry(rows, "paused").map(r => r.name), ["Bench"]);
  assert.deepEqual(searchRegistry(rows, "dahl").map(r => r.name), ["Meridian"]);
  assert.equal(searchRegistry(rows, "").length, 3);
});

test("registry static grants follow normalized defaults, denials, and explicit empty grants", () => {
  const cases = [
    { raw: { tools: ["calc", " calc ", "handoff", "request_approval", "browser", "web_search", "mcp:fixture", "unknown", null], deniedTools: ["calc", "calc", "unknown"], permissionMode: "bypassPermissions" }, expected: 2, mode: "default" },
    { raw: null, expected: DEFAULT_CAPABILITIES.tools.length, mode: "default" },
    { raw: "malformed", expected: DEFAULT_CAPABILITIES.tools.length, mode: "default" },
    { raw: { tools: "malformed", deniedTools: ["calc", "calc"], permissionMode: "invalid" }, expected: DEFAULT_CAPABILITIES.tools.length - 1, mode: "default" },
    { raw: { tools: [], toolLoop: true, mcpServers: [{ name: "fixture", transport: "http", url: "https://fixture.invalid" }], permissionMode: "plan" }, expected: 0, mode: "plan" },
    { raw: { tools: ["request_approval", "handoff", "handoff"], canHandoffTo: [], toolLoop: false, permissionMode: "plan" }, expected: 2, mode: "plan" },
    { raw: { tools: ["run_command", "connect_gmail", "unknown"], permissionMode: "auto" }, expected: 0, mode: "auto" },
  ];
  for (const { raw, expected, mode } of cases) {
    const agent = { ...agents[2], capabilities: raw };
    const before = structuredClone(agent);
    const [row] = buildRegistry([agent], [], new Map());
    const normalized = normaliseCapabilities(raw);
    assert.equal(row.tools, expected, JSON.stringify(raw));
    assert.equal(row.tools, resolveTools(normalized, { hasTeam: true }).length, "static grants precede team filtering");
    assert.equal(row.permissionMode, mode);
    assert.equal(row.permissionMode, normalized.permissionMode);
    assert.deepEqual(agent, before, "registry read must not edit capabilities");
  }
});

test("a static delegation/write grant is not evidence of a callable runtime tool", () => {
  const raw = { tools: ["handoff", "request_approval"], permissionMode: "plan", toolLoop: false, canHandoffTo: [] };
  const [row] = buildRegistry([{ ...agents[2], capabilities: raw }], [], new Map());
  assert.equal(row.tools, 2);
  assert.equal(row.permissionMode, "plan");
  assert.deepEqual(resolveTools(normaliseCapabilities(raw), { hasTeam: false }), ["request_approval"]);
});
