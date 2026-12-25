import { randomUUID } from "node:crypto";
import type { agents, goals, memories, messages, routines, runs, runSteps, skillVersions, skills, teams, watches } from "../db/schema.ts";
import { ATTACHMENT_OMISSION_KEY, portableMessages, type AttachmentCoverage } from "./portable-attachments.ts";
import { MAX_RESTORE_BYTES } from "./restore-availability.ts";
import { DORMANT_RESTORE_STATES, restoredRunStatus } from "./auth-restore-lifecycle.ts";

type Row = Record<string, unknown>;
type Scoped<T> = Omit<T, "workspaceId">;
type Collection = "teams" | "agents" | "messages" | "routines" | "runs" | "steps" | "memories" | "goals" | "watches" | "skills" | "skillVersions";
const collections: Collection[] = ["teams", "agents", "messages", "routines", "runs", "steps", "memories", "goals", "watches", "skills", "skillVersions"];
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX_COLLECTION = 10_000;
const MAX_TOTAL = 40_000;

export class RestoreInputError extends Error {}
const fail = (location: string, reason: string): never => { throw new RestoreInputError(location + ": " + reason); };
function record(raw: unknown, location: string): Row {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail(location, "expected an object.");
  return raw as Row;
}
function text(raw: unknown, fallback: string, location: string): string {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "string" || raw.includes("\0")) return fail(location, "expected valid text.");
  return raw;
}
function nonempty(raw: unknown, fallback: string, location: string): string {
  const result = text(raw, fallback, location);
  if (!result.trim()) return fail(location, "must not be empty.");
  return result;
}
function date(raw: unknown, location: string): Date | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return fail(location, "expected a timestamp.");
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) return fail(location, "invalid timestamp.");
  return parsed;
}
function integer(raw: unknown, fallback: number | null, location: string, min = 0): number | null {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < min || raw > 2_147_483_647) return fail(location, "expected a bounded integer.");
  return raw;
}
function id(raw: unknown, location: string): string {
  if (typeof raw !== "string" || !UUID.test(raw)) return fail(location, "expected a record id.");
  return raw.toLowerCase();
}
function timezone(raw: unknown, fallback: string, location: string): string {
  const zone = text(raw, fallback, location);
  if (!zone || zone.length > 100) return fail(location, "invalid time zone.");
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); } catch { return fail(location, "invalid time zone."); }
  return zone;
}
function onlyRole(raw: unknown, location: string): "user" | "assistant" {
  if (raw === "user" || raw === "assistant") return raw;
  return fail(location, "unsupported message role.");
}
type Indexed = { row: Row; location: string; id: string };

export type RestorePlan = {
  name: string; timezone: string;
  teams: Scoped<typeof teams.$inferInsert>[];
  agents: Scoped<typeof agents.$inferInsert>[];
  messages: Scoped<typeof messages.$inferInsert>[];
  routines: Scoped<typeof routines.$inferInsert>[];
  runs: Scoped<typeof runs.$inferInsert>[];
  steps: Scoped<typeof runSteps.$inferInsert>[];
  memories: Scoped<typeof memories.$inferInsert>[];
  goals: Scoped<typeof goals.$inferInsert>[];
  watches: Scoped<typeof watches.$inferInsert>[];
  skills: Scoped<typeof skills.$inferInsert>[];
  skillVersions: (typeof skillVersions.$inferInsert)[];
  attachmentCoverage: AttachmentCoverage;
  omittedHistory: { stepsWithoutRun: number; supersededMemoryLinks: number };
};

/**
 * Parse all supported v1 collections before opening a write transaction. Old ids live only in
 * typed local maps and never become destination foreign keys. Known historical windows can omit a
 * run/step or superseded note; never invent an FK or silently drop a conflicting current record.
 * Metadata is untrusted data, not an action card. Only re-sanitized attachment omissions survive.
 */
export function buildRestorePlan(input: unknown, now = new Date()): RestorePlan {
  const body = record(input, "Export");
  if (body.kind !== "arova-export" || body.version !== 1 || body.mode !== "full") {
    return fail("Export", "a full Arova v1 JSON export is required; audit exports cannot be restored.");
  }
  const workspace = record(body.workspace, "workspace");
  const title = nonempty(workspace.name, "Imported workspace", "workspace.name").trim();
  const name = title.slice(0, 48) + " (restored)";
  const zone = timezone(workspace.timezone, "UTC", "workspace.timezone");
  const rows = new Map<Collection, Indexed[]>();
  const ids = new Map<Collection, Map<string, string>>();
  let total = 0;
  for (const key of collections) {
    const items = body[key];
    if (!Array.isArray(items)) return fail(key, "missing collection.");
    total += items.length;
    if (items.length > MAX_COLLECTION || total > MAX_TOTAL) return fail(key, "restore exceeds the supported record limit.");
    const map = new Map<string, string>();
    rows.set(key, items.map((item, index) => {
      const location = key + "[" + (index + 1) + "]";
      const row = record(item, location);
      const oldId = id(row.id, location + ".id");
      if (map.has(oldId)) return fail(location + ".id", "duplicate record id.");
      const newId = randomUUID();
      map.set(oldId, newId);
      return { row, location, id: newId };
    }));
    ids.set(key, map);
  }
  const all = (key: Collection): Indexed[] => rows.get(key)!;
  const ref = (key: Collection, raw: unknown, location: string, optional = false, missingHistorical = false): string | null => {
    if ((raw === null || raw === undefined) && optional) return null;
    const old = id(raw, location);
    const found = ids.get(key)!.get(old);
    if (!found && (!missingHistorical || [...ids].some(([collection, map]) => collection !== key && map.has(old)))) return fail(location, "record reference is not in the correct export collection.");
    return found ?? null;
  };
  const created = (row: Row, location: string) => date(row.createdAt, location + ".createdAt") ?? now;
  const uniqueness = (values: Iterable<string>, location: string) => {
    const seen = new Set<string>();
    for (const value of values) {
      if (seen.has(value)) fail(location, "duplicate unique field.");
      seen.add(value);
    }
  };
  const omittedHistory = { stepsWithoutRun: 0, supersededMemoryLinks: 0 };
  const teamRows: RestorePlan["teams"] = all("teams").map(({ row, location, id }) => ({
    id, name: nonempty(row.name, "Imported organization", location + ".name"), brief: text(row.brief, "", location + ".brief"),
    creatorAgentId: ref("agents", row.creatorAgentId, location + ".creatorAgentId", true),
    leadAgentId: ref("agents", row.leadAgentId, location + ".leadAgentId", true), createdAt: created(row, location),
  }));
  uniqueness(teamRows.map(row => row.name), "teams.name");
  const agentRows: RestorePlan["agents"] = all("agents").map(({ row, location, id }) => ({
    id, name: nonempty(row.name, "Imported agent", location + ".name"), role: nonempty(row.role, "operator", location + ".role"),
    teamId: ref("teams", row.teamId, location + ".teamId", true), managerId: ref("agents", row.managerId, location + ".managerId", true),
    instructions: text(row.instructions, "", location + ".instructions"), provider: nonempty(row.provider, "auto", location + ".provider"),
    status: DORMANT_RESTORE_STATES.agentStatus,
    // A new seat gets no tool or inherited MCP permission from restored data, even after a later resume.
    capabilities: { tools: [], deniedTools: [], toolLoop: false, captureMemory: false, canConsult: [], canHandoffTo: [], mcpServers: [], mcpInheritance: "none", skills: [], permissionMode: "plan" },
    createdAt: created(row, location), deletedAt: date(row.deletedAt, location + ".deletedAt"),
  }));
  const agentById = new Map(agentRows.map(row => [row.id!, row]));
  for (const row of teamRows) {
    if (row.leadAgentId && agentById.get(row.leadAgentId)?.teamId !== row.id) row.leadAgentId = null; // A moved seat is no longer lead.
    // A creator may be a seat outside the organization, as allowed by the app.
  }
  for (const row of agentRows) {
    if (row.managerId && (!row.teamId || row.managerId === row.id || agentById.get(row.managerId)?.teamId !== row.teamId)) fail("agents.managerId", "invalid reporting relationship.");
  }
  // Detect reporting cycles once, rather than making board traversals follow imported cycles.
  const checkedManagers = new Set<string>();
  for (const row of agentRows) {
    let cursor: typeof row | undefined = row;
    const visiting = new Set<string>();
    while (cursor?.id && !checkedManagers.has(cursor.id)) {
      if (visiting.has(cursor.id)) fail("agents.managerId", "cyclic reporting relationship.");
      visiting.add(cursor.id);
      cursor = cursor.managerId ? agentById.get(cursor.managerId) : undefined;
    }
    for (const visited of visiting) checkedManagers.add(visited);
  }
  const portable = portableMessages(all("messages").map(x => x.row));
  const messageRows: RestorePlan["messages"] = all("messages").map(({ row, location, id }, index) => {
    const agentId = ref("agents", row.agentId, location + ".agentId", true);
    const teamId = ref("teams", row.teamId, location + ".teamId", true);
    if (!!agentId === !!teamId) return fail(location, "message must address exactly one agent or organization.");
    const omission = portable.messages[index].metadata[ATTACHMENT_OMISSION_KEY];
    return {
      id, agentId, teamId, role: onlyRole(row.role, location + ".role"), kind: "message", content: text(row.content, "", location + ".content"),
      metadata: omission ? { [ATTACHMENT_OMISSION_KEY]: omission } : {}, attachments: [], createdAt: created(row, location),
    };
  });
  const routineRows: RestorePlan["routines"] = all("routines").map(({ row, location, id }) => ({
    id, agentId: ref("agents", row.agentId, location + ".agentId")!,
    name: nonempty(row.name, "Imported routine", location + ".name"), description: text(row.description, "", location + ".description"),
    schedule: nonempty(row.schedule, "Every day at 8:00 AM", location + ".schedule"), timezone: timezone(row.timezone, zone, location + ".timezone"),
    icon: text(row.icon, "sparkles", location + ".icon"), enabled: false, nextRunAt: null, createdAt: created(row, location),
  }));
  const runRows: RestorePlan["runs"] = all("runs").map(({ row, location, id }) => {
    const startedAt = date(row.startedAt, location + ".startedAt") ?? now;
    const completedAt = date(row.completedAt, location + ".completedAt");
    const summary = text(row.summary, "", location + ".summary");
    const status = restoredRunStatus(row.status);
    const originalState = typeof row.status === "string" && /^[A-Z][A-Z_]{0,47}$/.test(row.status) ? row.status : "unknown";
    return {
      id, agentId: ref("agents", row.agentId, location + ".agentId")!, routineId: ref("routines", row.routineId, location + ".routineId", true),
      title: nonempty(row.title, "Imported run", location + ".title"), status,
      summary: status === "CANCELLED" && row.status !== "CANCELLED" ? "Imported historical run (" + originalState + "). No continuation was restored." + (summary ? "\n" + summary : "") : summary,
      initiator: text(row.initiator, "person", location + ".initiator"),
      inputTokens: integer(row.inputTokens, null, location + ".inputTokens"), outputTokens: integer(row.outputTokens, null, location + ".outputTokens"),
      startedAt, completedAt: completedAt ?? (status === "CANCELLED" && row.status !== "CANCELLED" ? now : null),
    };
  });
  // Full JSON historically limits runs and steps independently. Retain only steps whose parent
  // is in the same file; count missing parents instead of borrowing ids or inventing a run.
  const stepRows: RestorePlan["steps"] = all("steps").flatMap(({ row, location, id }) => {
    const runId = ref("runs", row.runId, location + ".runId", false, true);
    if (!runId) { omittedHistory.stepsWithoutRun++; return []; }
    return [{ id, runId, title: nonempty(row.title, "Imported step", location + ".title"), detail: text(row.detail, "", location + ".detail"), status: restoredRunStatus(row.status), createdAt: created(row, location) }];
  });
  const memoryRows: RestorePlan["memories"] = all("memories").map(({ row, location, id }) => {
    const teamId = ref("teams", row.teamId, location + ".teamId")!;
    const agentId = ref("agents", row.agentId, location + ".agentId", true);
    const supersedes = ref("memories", row.supersedes, location + ".supersedes", true, true);
    if (row.supersedes != null && !supersedes) omittedHistory.supersededMemoryLinks++;
    return { id, teamId, agentId, supersedes, kind: text(row.kind, "note", location + ".kind"), text: text(row.text, "", location + ".text"), pinned: row.pinned === true,
      sourceIds: [], hits: integer(row.hits, 0, location + ".hits")!, validFrom: date(row.validFrom, location + ".validFrom"), validTo: date(row.validTo, location + ".validTo"),
      lastUsedAt: date(row.lastUsedAt, location + ".lastUsedAt"), createdAt: created(row, location) };
  });
  const memoryById = new Map(memoryRows.map(row => [row.id!, row]));
  for (const row of memoryRows) {
    if (row.supersedes && (row.supersedes === row.id || memoryById.get(row.supersedes)?.teamId !== row.teamId)) fail("memories.supersedes", "invalid historical relationship.");
  }
  // Superseded notes are excluded from retrieval. A cycle would hide every member forever;
  // reject malformed historical chains rather than restoring contradictory memory state.
  const checkedMemory = new Set<string>();
  for (const row of memoryRows) {
    let cursor: typeof row | undefined = row;
    const visiting = new Set<string>();
    while (cursor?.id && !checkedMemory.has(cursor.id)) {
      if (visiting.has(cursor.id)) fail("memories.supersedes", "cyclic historical relationship.");
      visiting.add(cursor.id);
      cursor = cursor.supersedes ? memoryById.get(cursor.supersedes) : undefined;
    }
    for (const visited of visiting) checkedMemory.add(visited);
  }
  const goalRows: RestorePlan["goals"] = all("goals").map(({ row, location, id }) => ({
    id, title: nonempty(row.title, "Imported goal", location + ".title"), description: text(row.description, "", location + ".description"),
    successCriteria: text(row.successCriteria, "", location + ".successCriteria"), cadence: nonempty(row.cadence, "Every day at 8:00 AM", location + ".cadence"),
    status: "paused", nextCheckAt: null, createdBy: "import", createdAt: created(row, location),
  }));
  const watchRows: RestorePlan["watches"] = all("watches").map(({ row, location, id }) => ({
    id, goalId: ref("goals", row.goalId, location + ".goalId", true), title: nonempty(row.title, "Imported watch", location + ".title"),
    url: nonempty(row.url, "https://example.com", location + ".url"), condition: text(row.condition, "changed", location + ".condition"), comparator: text(row.comparator, "", location + ".comparator"),
    cadence: nonempty(row.cadence, "Every hour", location + ".cadence"), enabled: false, nextCheckAt: null, createdAt: created(row, location),
  }));
  const skillRows: RestorePlan["skills"] = all("skills").map(({ row, location, id }) => {
    const scope = text(row.scope, "org", location + ".scope");
    const teamId = ref("teams", row.teamId, location + ".teamId", true);
    const agentId = ref("agents", row.agentId, location + ".agentId", true);
    if (!["org", "team", "seat"].includes(scope)) return fail(location + ".scope", "unsupported skill scope.");
    return { id, scope, teamId, agentId, name: nonempty(row.name, "Imported skill", location + ".name"),
      slug: nonempty(row.slug, "imported-" + id.slice(0, 8), location + ".slug"), description: text(row.description, "", location + ".description"), status: "draft",
      instructions: text(row.instructions, "", location + ".instructions"), toolGrants: [], currentVersion: integer(row.currentVersion, 1, location + ".currentVersion", 1)!,
      createdBy: "import", createdAt: created(row, location), updatedAt: now };
  });
  const versionRows: RestorePlan["skillVersions"] = all("skillVersions").map(({ row, location, id }) => ({
    id, skillId: ref("skills", row.skillId, location + ".skillId")!, version: integer(row.version, 1, location + ".version", 1)!,
    instructions: text(row.instructions, "", location + ".instructions"), toolGrants: [], notes: "Imported as historical draft", createdAt: created(row, location),
  }));
  uniqueness(skillRows.map(row => row.slug), "skills.slug");
  uniqueness(versionRows.map(row => row.skillId + ":" + row.version), "skillVersions.version");
  // Version windows can leave the active version out of the file. A newly restored draft must
  // always have a consistent current version; snapshot the imported current instructions if needed.
  const knownVersions = new Set(versionRows.map(row => row.skillId + ":" + row.version));
  for (const row of skillRows) {
    if (!knownVersions.has(row.id + ":" + row.currentVersion)) {
      versionRows.push({ id: randomUUID(), skillId: row.id!, version: row.currentVersion!, instructions: row.instructions, toolGrants: [], notes: "Imported current draft snapshot", createdAt: now });
    }
  }
  const versionsBySkill = new Map<string, RestorePlan["skillVersions"]>();
  for (const version of versionRows) {
    const group = versionsBySkill.get(version.skillId) ?? [];
    group.push(version); versionsBySkill.set(version.skillId, group);
  }
  for (const row of skillRows) {
    const group = versionsBySkill.get(row.id!)!.sort((a, b) => a.version - b.version);
    const active = group.find(v => v.version === row.currentVersion);
    if (!active) fail("skills.currentVersion", "current draft snapshot is missing.");
    if (active!.instructions !== row.instructions) fail("skills.currentVersion", "current draft and its immutable version disagree; obtain a fresh export.");
    group.forEach((version, index) => { version.version = index + 1; });
    row.currentVersion = active!.version;
  }
  return { name, timezone: zone, teams: teamRows, agents: agentRows, messages: messageRows, routines: routineRows, runs: runRows, steps: stepRows, memories: memoryRows, goals: goalRows, watches: watchRows, skills: skillRows, skillVersions: versionRows, attachmentCoverage: portable.attachmentCoverage, omittedHistory };
}

/** Limit actual bytes, including bodies sent without Content-Length. No unbounded request.json(). */
export async function readRestoreJson(request: Request, maxBytes = MAX_RESTORE_BYTES): Promise<unknown> {
  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw new RestoreInputError("Export exceeds the supported 32 MiB JSON size.");
  if (!request.body) throw new RestoreInputError("A full JSON export is required.");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, result = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) { await reader.cancel(); throw new RestoreInputError("Export exceeds the supported 32 MiB JSON size."); }
      result += decoder.decode(value, { stream: true });
    }
    result += decoder.decode();
    return JSON.parse(result) as unknown;
  } catch (error) {
    if (error instanceof RestoreInputError) throw error;
    throw new RestoreInputError("The export is not valid UTF-8 JSON.");
  } finally { reader.releaseLock(); }
}
