import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRestorePlan, readRestoreJson, RestoreInputError } from "./restore-plan.ts";
import { ATTACHMENT_OMISSION_KEY } from "./portable-attachments.ts";
import { persistRestorePlan } from "./restore-persist.ts";
import { getTableName, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

// Fictional IDs exhibit forward/backward references and unrelated collections. No live export.
export const restoreIds = {
  team: "40000000-0000-4000-8000-000000000001",
  lead: "40000000-0000-4000-8000-000000000002",
  report: "40000000-0000-4000-8000-000000000003",
  message: "40000000-0000-4000-8000-000000000004",
  routine: "40000000-0000-4000-8000-000000000005",
  run: "40000000-0000-4000-8000-000000000006",
  step: "40000000-0000-4000-8000-000000000007",
  memoryOld: "40000000-0000-4000-8000-000000000008",
  memoryNew: "40000000-0000-4000-8000-000000000009",
  goal: "40000000-0000-4000-8000-000000000010",
  watch: "40000000-0000-4000-8000-000000000011",
  skill: "40000000-0000-4000-8000-000000000012",
  version: "40000000-0000-4000-8000-000000000013",
  absent: "40000000-0000-4000-8000-000000000099",
  orphanStep: "40000000-0000-4000-8000-000000000098",
};
const ids = restoreIds;
export function restoreFixture(): Record<string, unknown> {
  return {
    kind: "arova-export", version: 1, mode: "full",
    workspace: { id: ids.absent, name: "Fixture", timezone: "UTC", pausedAt: null },
    teams: [{ id: ids.team, name: "Fictional org", leadAgentId: ids.lead, creatorAgentId: ids.report }],
    agents: [{ id: ids.report, name: "Report", role: "Analyst", teamId: ids.team, managerId: ids.lead, status: "ACTIVE", capabilities: { tools: ["unknown"], toolLoop: true } }, { id: ids.lead, name: "Lead", role: "Lead", teamId: ids.team, status: "ACTIVE" }],
    messages: [{ id: ids.message, agentId: ids.report, role: "assistant", content: "Historical note", kind: "approval", metadata: { approvalId: ids.absent, toolCall: { arguments: "fixture" } }, attachments: [{ id: ids.absent, name: "fixture.txt", mime: "text/plain", size: 3 }] }],
    routines: [{ id: ids.routine, agentId: ids.lead, name: "Fixture routine", description: "Historical routine", schedule: "Every hour", timezone: "UTC", enabled: true, nextRunAt: "2026-12-25T01:00:00Z" }],
    runs: [{ id: ids.run, agentId: ids.lead, routineId: ids.routine, title: "Fixture run", status: "RUNNING", idempotencyKey: "old", summary: "Old summary", startedAt: "2026-12-25T00:00:00Z" }],
    steps: [{ id: ids.step, runId: ids.run, title: "Fixture step", status: "RUNNING" }, { id: ids.orphanStep, runId: ids.absent, title: "Truncated parent" }],
    memories: [{ id: ids.memoryNew, teamId: ids.team, agentId: ids.report, text: "New note", supersedes: ids.memoryOld, sourceIds: [ids.message] }, { id: ids.memoryOld, teamId: ids.team, text: "Old note", supersedes: ids.absent }],
    goals: [{ id: ids.goal, title: "Fixture goal", status: "active", nextCheckAt: "2026-12-25T01:00:00Z" }],
    watches: [{ id: ids.watch, goalId: ids.goal, title: "Fixture watch", url: "https://example.invalid", enabled: true }],
    skills: [{ id: ids.skill, name: "Fixture skill", slug: "fixture-skill", scope: "seat", agentId: ids.lead, instructions: "Fixture only.", status: "active", toolGrants: ["unknown"], currentVersion: 2 }],
    skillVersions: [{ id: ids.version, skillId: ids.skill, version: 1, instructions: "Old version.", toolGrants: ["unknown"] }],
    sessions: [{ id: ids.absent }], channels: [{ id: ids.absent }], jobs: [{ id: ids.absent }], approvals: [{ id: ids.absent }],
  };
}
const records = (body: Record<string, unknown>, key: string) => body[key] as Record<string, unknown>[];

test("v1 preflight rebuilds typed references even in reverse order and drops all active permissions", () => {
  const plan = buildRestorePlan(restoreFixture());
  const [report, lead] = plan.agents;
  const [team] = plan.teams;
  assert.notEqual(report.id, ids.report);
  assert.equal(report.managerId, lead.id);
  assert.equal(report.teamId, team.id);
  assert.equal(team.leadAgentId, lead.id);
  assert.equal(team.creatorAgentId, report.id);
  assert.ok(plan.agents.every(a => a.status === "PAUSED" && Array.isArray(a.capabilities?.tools) && a.capabilities.tools.length === 0 && a.capabilities.mcpInheritance === "none" && a.capabilities.toolLoop === false));
  assert.equal(plan.messages[0].agentId, report.id);
  assert.equal(plan.messages[0].kind, "message");
  assert.deepEqual(Object.keys(plan.messages[0].metadata!), [ATTACHMENT_OMISSION_KEY]);
  assert.deepEqual(plan.messages[0].attachments, []);
  assert.deepEqual(plan.attachmentCoverage, { bytesIncluded: false, omittedReferences: 1, affectedMessages: 1 });
  assert.equal(plan.routines[0].enabled, false);
  assert.equal(plan.routines[0].nextRunAt, null);
  assert.equal(plan.runs[0].routineId, plan.routines[0].id);
  assert.equal(plan.runs[0].status, "CANCELLED");
  assert.match(plan.runs[0].summary!, /RUNNING.*No continuation/);
  assert.equal(plan.runs[0].idempotencyKey, undefined);
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].runId, plan.runs[0].id);
  assert.equal(plan.steps[0].status, "CANCELLED");
  assert.equal(plan.memories[0].supersedes, plan.memories[1].id);
  assert.equal(plan.memories[1].supersedes, null);
  assert.deepEqual(plan.memories[0].sourceIds, []);
  assert.deepEqual(plan.omittedHistory, { stepsWithoutRun: 1, supersededMemoryLinks: 1 });
  assert.equal(plan.goals[0].status, "paused");
  assert.equal(plan.goals[0].nextCheckAt, null);
  assert.equal(plan.watches[0].goalId, plan.goals[0].id);
  assert.equal(plan.watches[0].enabled, false);
  assert.equal(plan.watches[0].nextCheckAt, null);
  assert.equal(plan.skills[0].status, "draft");
  assert.deepEqual(plan.skills[0].toolGrants, []);
  assert.equal(plan.skills[0].agentId, lead.id);
  assert.deepEqual(plan.skillVersions.map(v => [v.version, v.skillId, v.toolGrants]), [[1, plan.skills[0].id, []], [2, plan.skills[0].id, []]]);
  assert.ok(!JSON.stringify(plan).includes(ids.absent));
  assert.ok(!("jobs" in plan) && !("sessions" in plan) && !("approvals" in plan) && !("channels" in plan));
});

test("bad export shape, duplicate IDs, bogus FK, wrong role, cycle and invalid date fail before writes", () => {
  const cases: ((body: Record<string, unknown>) => void)[] = [
    body => { body.mode = "audit"; },
    body => { delete body.skills; },
    body => { body.agents = [null]; },
    body => { records(body, "agents").push({ ...records(body, "agents")[0] }); },
    body => { records(body, "routines")[0].agentId = ids.team; },
    body => { records(body, "steps")[0].runId = ids.team; },
    body => { records(body, "messages")[0].teamId = ids.team; },
    body => { records(body, "messages")[0].role = "system"; },
    body => { records(body, "agents")[1].managerId = ids.report; },
    body => { records(body, "memories")[1].supersedes = ids.memoryNew; },
    body => { records(body, "skills")[0].currentVersion = 1; },
    body => { records(body, "agents")[0].deletedAt = "bad"; },
    body => { records(body, "runs")[0].inputTokens = -1; },
    body => { records(body, "skills")[0].scope = "unknown"; },
    body => { records(body, "teams").push({ ...records(body, "teams")[0], id: ids.absent }); },
  ];
  for (const mutate of cases) {
    const fixture = restoreFixture();
    mutate(fixture);
    assert.throws(() => buildRestorePlan(fixture), RestoreInputError);
  }
});

test("row limit rejects oversized collection before mapping it", () => {
  const fixture = restoreFixture();
  fixture.agents = Array(10_001).fill({});
  assert.throws(() => buildRestorePlan(fixture), /record limit/);
});

test("bounded stream reader counts UTF-8 bytes without relying on Content-Length", async () => {
  assert.deepEqual(await readRestoreJson(new Request("http://fixture.invalid", { method: "POST", body: '{"ok":"é"}' }), 30), { ok: "é" });
  await assert.rejects(readRestoreJson(new Request("http://fixture.invalid", { method: "POST", body: '{"ok":"é"}' }), 10), /size/);
  await assert.rejects(readRestoreJson(new Request("http://fixture.invalid", { method: "POST", body: "{}", headers: { "content-length": "100" } }), 10), /size/);
  await assert.rejects(readRestoreJson(new Request("http://fixture.invalid", { method: "POST", body: "not-json" }), 30), /UTF-8 JSON/);
});

test("transaction writer scopes every batch to the new workspace and handles self-links after inserts", async () => {
  const plan = buildRestorePlan(restoreFixture());
  const destination = "60000000-0000-4000-8000-000000000001";
  const writes: { table: string; values: Record<string, unknown>[] }[] = [];
  const updates: { sql: string; params: unknown[] }[] = [];
  const dialect = new PgDialect();
  const tx = {
    insert: (table: Parameters<typeof getTableName>[0]) => ({ values: async (values: Record<string, unknown>[]) => { writes.push({ table: getTableName(table), values }); } }),
    execute: async (query: SQL) => { updates.push(dialect.sqlToQuery(query)); },
  } as unknown as Parameters<typeof persistRestorePlan>[0];
  await persistRestorePlan(tx, destination, plan);
  assert.deepEqual(writes.map(x => x.table), ["teams","agents","messages","routines","runs","run_steps","memories","goals","watches","skills","skill_versions"]);
  for (const write of writes) {
    assert.ok(write.values.length > 0 && write.values.length <= 200);
    if (write.table !== "skill_versions") assert.ok(write.values.every(row => row.workspaceId === destination));
    else assert.ok(write.values.every(row => row.skillId === plan.skills[0].id));
  }
  assert.ok(writes.find(w=>w.table==="agents")!.values.every(row=>row.managerId===null && row.status==="PAUSED"));
  assert.ok(writes.find(w=>w.table==="memories")!.values.every(row=>row.supersedes===null));
  assert.equal(updates.length,2);
  assert.match(updates[0].sql,/update "agents" set manager_id/);
  assert.match(updates[0].sql,/"agents"\."workspace_id" = /);
  assert.deepEqual(updates[0].params,[plan.agents[0].id,plan.agents[1].id,destination]);
  assert.match(updates[1].sql,/update "memories" set supersedes/);
  assert.match(updates[1].sql,/"memories"\."workspace_id" = /);
  assert.deepEqual(updates[1].params,[plan.memories[0].id,plan.memories[1].id,destination]);
});


test("interrupted history reports its original inert status and preserves unknown terminal timestamps", () => {
  const fixture = restoreFixture();
  records(fixture, "runs")[0].status = "WAITING_FOR_TOOL";
  const plan = buildRestorePlan(fixture);
  assert.equal(plan.runs[0].status, "CANCELLED");
  assert.match(plan.runs[0].summary!, /WAITING_FOR_TOOL.*No continuation/);
  records(fixture, "runs")[0].status = "COMPLETED";
  const completed = buildRestorePlan(fixture);
  assert.equal(completed.runs[0].completedAt, null);
  assert.equal(completed.runs[0].summary, "Old summary");
});
