import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { digests, evalSuites, messages, routines, runs, runSteps, schedulerHeartbeats, watches, workspaces } from "@/db/schema";
import { audit } from "@/lib/audit";
import { enqueueJob, queueWorkerIsLive } from "@/lib/work-queue";
import { occurrenceKey } from "@/lib/jobs";
import { finishRun } from "@/lib/run-contract";
import { drizzleRunStore } from "@/lib/run-contract-drizzle";
import { missedIntervalMs, nextRunAt, parseSchedule } from "@/lib/scheduler";
import { nextFatigue } from "@/lib/fatigue";
import { completionText, estimateTokens, loadProfiles, requestCompletion, resolveForAgent, usageFromJson } from "@/lib/model-gateway";
import { overQuota, recordUsage } from "@/lib/budget";
import { normaliseCapabilities, tokenBudgetFor } from "@/lib/tools";
import { splitReasoning } from "@/lib/markdown";
import { notifyChannels, ownedAgent, peersOf, recentTurns, systemPromptFor } from "@/lib/board-core";
import { num } from "@/lib/budget";
import { ensureAgentVersion } from "@/lib/versions-drizzle";
import { checkDatabaseSchema, createReadinessProbe, READINESS_TIMEOUT_MS } from "@/lib/schema-readiness";

const requestTimeoutMs = () => num(process.env.MODEL_TIMEOUT_MS, 45000);

/** The routine clock and reaper, process-local by design; SQL claims are the cross-process fence. */
// All three scheduling entry points share one bounded catalog probe. No cached success for intake:
// unlike a health display, a new pass must check the current schema before writing or claiming.
const schedulerSchemaReady = createReadinessProbe(checkDatabaseSchema, READINESS_TIMEOUT_MS, 0);

/** Routines currently executing in this process, so one tick cannot start the same run twice. */
export const inFlight = new Set<string>();
/** Brief runs this process is still driving, so the reaper never closes a live brief as interrupted. */
export const liveRuns = new Set<string>();

/**
 * Serialize a schedule mutation with a workspace pause. A short SHARE row lock lasts through the
 * claim transaction (only the UPDATE statement for inline/anchor claims, also enqueue for queued
 * occurrences), never over an execution or provider call. If pause wins first, the active-row
 * predicate is rechecked and the occurrence cannot be anchored or claimed.
 */
const activeWorkspaceAtClaim = (workspaceId: string) =>
  sql`exists (select 1 from ${workspaces} where ${workspaces.id} = ${workspaceId} and ${workspaces.pausedAt} is null for share)`;

/** Only queued occurrences cross this boundary. Both schedule advancement and a durable
 * job (new or the existing occurrence id) commit together. The active-workspace SHARE lock
 * from the claim remains held through enqueue, so pause cannot interleave between them.
 * Never put inline routine execution, a provider call or delivery in this transaction. */
type ScheduleClaim = (executor: Pick<typeof db, "update">) => PromiseLike<unknown[]>;
async function claimAndEnqueue(claim: ScheduleClaim, input: Parameters<typeof enqueueJob>[0]) {
  return db.transaction(async tx => {
    if (!(await claim(tx)).length) return null;
    const enqueued = await enqueueJob(input, tx);
    if (!enqueued.id) throw new Error("The claimed schedule's durable job was not confirmed.");
    return enqueued;
  });
}

/**
 * The scheduler tick. The in-process worker calls this too. A board read still claims due work
 * so a workspace opened with the worker off does not silently skip. When a durable-queue worker
 * is live (spec 30) the claimed occurrence becomes a job row and the queue worker executes it
 * with leases and retries; when no worker is live, this process executes inline exactly as it
 * always has, so the always-on guarantee never depends on an optional second process.
 */
async function tickSchedules(workspaceId: string): Promise<Promise<unknown>[]> {
  const now = new Date();
  const started: Promise<unknown>[] = [];
  const [ws] = await db.select({ timezone: workspaces.timezone }).from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.pausedAt))).limit(1);
  if (!ws) return started;
  // Routines saved before this feature have no due time; give them one rather than showing "not scheduled".
  const unanchored = await db.select().from(routines).where(and(eq(routines.workspaceId, workspaceId), eq(routines.enabled, true), isNull(routines.nextRunAt))).limit(10);
  for (const row of unanchored) {
    const first = nextRunAt(row.schedule, row.timezone || ws?.timezone || "UTC", now);
    if (first) await db.update(routines).set({ nextRunAt: first })
      .where(and(eq(routines.id, row.id), isNull(routines.nextRunAt), activeWorkspaceAtClaim(workspaceId)));
  }
  const queueLive = await queueWorkerIsLive(now);
  const due = await db.select().from(routines)
    .where(and(eq(routines.workspaceId, workspaceId), eq(routines.enabled, true), lte(routines.nextRunAt, now), sql`${routines.nextRunAt} IS NOT NULL`))
    .orderBy(routines.nextRunAt).limit(20);
  // A cold start used to claim the entire overdue backlog of every workspace at once (measured: 157
  // routines in one tick). The cap above is per workspace; across workspaces the pass below bounds
  // how many are claimed per tick, so a re-armed server drains the backlog in steps, not in a stampede.
  for (const routine of due) {
    if (inFlight.has(routine.id)) continue;
    // Claim by predicate, not by the value we read. Postgres re-checks the WHERE clause after the
    // row lock, so a second tab that races us finds it no longer due and skips. Comparing the
    // timestamp itself would never match: the column keeps microseconds, a JS Date keeps milliseconds.
    const dueAt = routine.nextRunAt;
    const next = nextRunAt(routine.schedule, routine.timezone || ws?.timezone || "UTC", now);
    const schedule = parseSchedule(routine.schedule);
    const missed = schedule && routine.nextRunAt ? missedIntervalMs(schedule, routine.nextRunAt, now) : false;
    const claim = (executor: Pick<typeof db, "update">) => executor.update(routines)
      .set({ lastRunAt: now, nextRunAt: next, lastStatus: queueLive ? "QUEUED" : "RUNNING" })
      .where(and(eq(routines.id, routine.id), lte(routines.nextRunAt, now), activeWorkspaceAtClaim(workspaceId)))
      .returning();
    if (queueLive) {
      // The occurrence instant is the idempotency key: however many ticks race, one job row exists
      // for this exact scheduled slot. A RETRYING attempt is the queue's business, not the clock's.
      const enqueued = await claimAndEnqueue(claim, { workspaceId, kind: "routine", subjectId: routine.id, payload: { routineId: routine.id }, idempotencyKey: occurrenceKey("routine", routine.id, dueAt ?? now), createdBy: "tick" });
      if (enqueued && !enqueued.deduplicated) started.push(Promise.resolve(enqueued.id));
      continue;
    }
    // Inline execution retains its existing non-transactional claim and execution path.
    const [claimed] = await claim(db);
    if (!claimed) continue;
    inFlight.add(routine.id);
    started.push(executeRoutine(workspaceId, routine, now, claimed.nextRunAt, undefined, missed).catch(error => console.error("Routine failed", error instanceof Error ? error.message : "unknown error")).finally(() => inFlight.delete(routine.id)));
  }
  // Spec 36b — due watches enqueue the same way, but they never execute in the request path: an
  // observation fetch can take seconds, and a board read must not wait on it. Without a live
  // worker the claimed check waits as a QUEUED job and the board says so, instead of pretending.
  const dueWatches = await db.select().from(watches)
    .where(and(eq(watches.workspaceId, workspaceId), eq(watches.enabled, true), lte(watches.nextCheckAt, now), sql`${watches.nextCheckAt} IS NOT NULL`))
    .orderBy(watches.nextCheckAt).limit(20);
  for (const watch of dueWatches) {
    const dueAt = watch.nextCheckAt;
    const nextCheck = nextRunAt(watch.cadence, ws?.timezone || "UTC", now);
    const enqueued = await claimAndEnqueue(
      tx => tx.update(watches).set({ lastCheckedAt: now, nextCheckAt: nextCheck })
        .where(and(eq(watches.id, watch.id), lte(watches.nextCheckAt, now), activeWorkspaceAtClaim(workspaceId))).returning(),
      { workspaceId, kind: "watch_check", subjectId: watch.id, payload: { watchId: watch.id }, idempotencyKey: occurrenceKey("watch_check", watch.id, dueAt ?? now), createdBy: "tick" },
    );
    if (enqueued && !enqueued.deduplicated) started.push(Promise.resolve(enqueued.id));
  }
  // Spec 44 — due digests enqueue the same way (queue-only: a board read must not wait on one).
  const dueDigests = await db.select().from(digests)
    .where(and(eq(digests.workspaceId, workspaceId), eq(digests.enabled, true), lte(digests.nextSendAt, now), sql`${digests.nextSendAt} IS NOT NULL`))
    .orderBy(digests.nextSendAt).limit(5);
  for (const digest of dueDigests) {
    const dueAt = digest.nextSendAt;
    const nextSend = nextRunAt(digest.cadence, ws?.timezone || "UTC", now);
    const enqueued = await claimAndEnqueue(
      tx => tx.update(digests).set({ nextSendAt: nextSend })
        .where(and(eq(digests.id, digest.id), lte(digests.nextSendAt, now), activeWorkspaceAtClaim(workspaceId))).returning(),
      { workspaceId, kind: "digest", subjectId: digest.id, payload: { digestId: digest.id }, idempotencyKey: occurrenceKey("digest", digest.id, dueAt ?? now), createdBy: "tick" },
    );
    if (enqueued && !enqueued.deduplicated) started.push(Promise.resolve(enqueued.id));
  }
  // Spec 54 — due suites enqueue as durable eval jobs: continuous evals ride the same queue, the
  // same claim and the same honest SKIP the board and the CI gate use.
  const dueSuites = await db.select().from(evalSuites)
    .where(and(eq(evalSuites.workspaceId, workspaceId), sql`${evalSuites.cadence} IS NOT NULL`, lte(evalSuites.nextRunAt, now), sql`${evalSuites.nextRunAt} IS NOT NULL`))
    .orderBy(evalSuites.nextRunAt).limit(5);
  for (const suite of dueSuites) {
    const dueAt = suite.nextRunAt;
    const next = nextRunAt(suite.cadence!, ws?.timezone || "UTC", now);
    const enqueued = await claimAndEnqueue(
      tx => tx.update(evalSuites).set({ nextRunAt: next })
        .where(and(eq(evalSuites.id, suite.id), lte(evalSuites.nextRunAt, now), activeWorkspaceAtClaim(workspaceId))).returning(),
      { workspaceId, kind: "eval_suite", subjectId: suite.id, payload: { suiteId: suite.id }, idempotencyKey: occurrenceKey("eval_suite", suite.id, dueAt ?? now), createdBy: "tick" },
    );
    if (enqueued && !enqueued.deduplicated) started.push(Promise.resolve(enqueued.id));
  }
  return started;
}

/** A run still RUNNING after this long was cut off by a restart or a crash; no model call lasts this long. */
const STUCK_RUN_MS = 15 * 60_000;

/** Close runs that a restart orphaned, so a 24/7 scheduler never shows a routine "running" for days. */
async function reapStuckRuns(): Promise<number> {
  const cutoff = new Date(Date.now() - STUCK_RUN_MS);
  const stuck = await db.select().from(runs).where(and(eq(runs.status, "RUNNING"), lte(runs.startedAt, cutoff))).limit(50);
  for (const run of stuck) {
    if (run.routineId ? inFlight.has(run.routineId) : liveRuns.has(run.id)) continue;
    await db.update(runs).set({ status: "FAILED", completedAt: new Date(), summary: "Interrupted: the server restarted or stopped before this run finished. Nothing further was executed." }).where(eq(runs.id, run.id));
    await db.insert(runSteps).values({ workspaceId: run.workspaceId, runId: run.id, title: "Interrupted", detail: "Closed by the scheduler after the server stopped mid-run.", status: "FAILED" });
    if (run.routineId) await db.update(routines).set({ lastStatus: "FAILED" }).where(and(eq(routines.id, run.routineId), eq(routines.lastStatus, "RUNNING")));
    await audit(run.workspaceId, run.agentId, "run.interrupted", run.title);
  }
  return stuck.length;
}

/** Board-load fallback uses the same preflight as every automatic clock. Do not reap or claim
 * from an old/partial schema merely because a board request reached its background callback. */
export async function tickWorkspaceOnLoad(workspaceId: string): Promise<boolean> {
  if (!await schedulerSchemaReady()) return false;
  await reapStuckRuns();
  await tickSchedules(workspaceId);
  return true;
}

export type TickSource = "worker" | "cron";
type TickResult = { ok: false } | { ok: true; workspaces: number; claimed: number; reaped: number };

/**
 * One pass over every workspace. This is what makes the scheduler always-on: the in-process worker
 * (src/instrumentation.ts) calls it on an interval, and /api/cron calls it for an outside clock.
 * `wait` is for serverless callers whose process may be frozen the moment the response is sent.
 */
export async function tickAllWorkspaces(source: TickSource, options: { wait?: boolean; recordWorkerStart?: boolean } = {}): Promise<TickResult> {
  // Fail before every database write (including start/heartbeat and the historical reaper).
  // Do not persist a misleading fresh tick or a partial claim when readiness refused intake.
  if (!await schedulerSchemaReady()) return { ok: false };
  if (source === "worker" && options.recordWorkerStart) {
    await markWorkerStarted().catch(() => console.warn("[arova] could not record scheduler start"));
  }
  let claimed = 0, reaped = 0, failure: string | null = null;
  let workspaceCount = 0;
  try {
    reaped = await reapStuckRuns();
    const now = new Date();
    // Spec 30/44/54 — the always-on pass covers every queue-bearing table, not just routines: a
    // workspace whose only due work is a digest, a watch or a scheduled suite must tick too.
    // Paused workspaces must not occupy the bounded due-workspace budget or advance schedules.
    const due = await db.selectDistinct({ workspaceId: routines.workspaceId }).from(routines)
      .innerJoin(workspaces, eq(workspaces.id, routines.workspaceId))
      .where(and(isNull(workspaces.pausedAt), eq(routines.enabled, true), or(isNull(routines.nextRunAt), lte(routines.nextRunAt, now))));
    const dueSuites = await db.selectDistinct({ workspaceId: evalSuites.workspaceId }).from(evalSuites)
      .innerJoin(workspaces, eq(workspaces.id, evalSuites.workspaceId))
      .where(and(isNull(workspaces.pausedAt), sql`${evalSuites.cadence} IS NOT NULL`, or(isNull(evalSuites.nextRunAt), lte(evalSuites.nextRunAt, now))));
    const dueDigests = await db.selectDistinct({ workspaceId: digests.workspaceId }).from(digests)
      .innerJoin(workspaces, eq(workspaces.id, digests.workspaceId))
      .where(and(isNull(workspaces.pausedAt), eq(digests.enabled, true), or(isNull(digests.nextSendAt), lte(digests.nextSendAt, now))));
    const dueWatches = await db.selectDistinct({ workspaceId: watches.workspaceId }).from(watches)
      .innerJoin(workspaces, eq(workspaces.id, watches.workspaceId))
      .where(and(isNull(workspaces.pausedAt), eq(watches.enabled, true), or(isNull(watches.nextCheckAt), lte(watches.nextCheckAt, now))));
    const workspaceIds = new Set([...due, ...dueSuites, ...dueDigests, ...dueWatches].map(r => r.workspaceId));
    const dueList = [...workspaceIds].map(workspaceId => ({ workspaceId }));
    // One tick never opens an unbounded number of per-workspace passes. Whatever is left waits for
    // the next beat, which is what keeps a restart from firing every overdue routine at once.
    const MAX_TICK_WORKSPACES = 20;
    workspaceCount = dueList.length;
    const pending: Promise<unknown>[] = [];
    for (const { workspaceId } of dueList.slice(0, MAX_TICK_WORKSPACES)) {
      try {
        const started = await tickSchedules(workspaceId);
        claimed += started.length;
        pending.push(...started);
      } catch (error) {
        failure = error instanceof Error ? error.message.slice(0, 200) : "unknown error";
        console.error("Scheduler tick failed", failure);
      }
    }
    if (options.wait) await Promise.allSettled(pending);
  } catch (error) {
    failure = error instanceof Error ? error.message.slice(0, 200) : "unknown error";
    console.error("Scheduler pass failed", failure);
  }
  await db.insert(schedulerHeartbeats).values({ source, ticks: 1, lastClaimed: claimed, totalClaimed: claimed, lastError: failure })
    .onConflictDoUpdate({ target: schedulerHeartbeats.source, set: { lastTickAt: new Date(), ticks: sql`${schedulerHeartbeats.ticks} + 1`, lastClaimed: claimed, totalClaimed: sql`${schedulerHeartbeats.totalClaimed} + ${claimed}`, lastError: failure } })
    .catch(error => console.error("Heartbeat write failed", error instanceof Error ? error.message : "unknown error"));
  return { ok: true, workspaces: workspaceCount, claimed, reaped };
}

/** Called only after the first admitted in-process tick, never while the schema is unavailable. */
async function markWorkerStarted() {
  await db.insert(schedulerHeartbeats).values({ source: "worker", ticks: 0 })
    .onConflictDoUpdate({ target: schedulerHeartbeats.source, set: { startedAt: new Date(), lastTickAt: new Date(), ticks: 0, lastClaimed: 0, lastError: null } });
}

/** One scheduled execution: a real run, real steps, and the answer posted into the agent's thread. */
export async function executeRoutine(workspaceId: string, routine: typeof routines.$inferSelect, startedAt: Date, nextRun: Date | null, manual?: { idempotencyKey: string }, missed = false): Promise<{ runId: string; status: string; summary: string }> {
  const [run] = await db.insert(runs).values({ workspaceId, agentId: routine.agentId, routineId: routine.id, title: routine.name, status: "RUNNING", summary: manual ? "Started by you with Run now" : missed ? "The scheduled instant was missed; this is the single catch-up." : `Scheduled for ${startedAt.toISOString()}`, initiator: manual ? "person" : "routine", idempotencyKey: manual?.idempotencyKey, startedAt }).returning();
  let outcome = { runId: run.id, status: "RUNNING", summary: "" };
  let agentName = "";
  let teamId: string | null = null;
  const step = (title: string, detail = "") => db.insert(runSteps).values({ workspaceId, runId: run.id, title, detail });
  const finish = async (status: string, summary: string): Promise<{ runId: string; status: string; summary: string }> => {
    const storedSummary = missed ? `Missed the scheduled slot; caught up once. ${summary}`.slice(0, 280) : summary;
    // A cancel that already landed wins: the run row is only ours while it is still RUNNING.
    const stored = await finishRun(drizzleRunStore, run.id, status, storedSummary);
    if (stored === "already-finished") {
      if (!manual) await db.update(routines).set({ lastStatus: "CANCELLED" }).where(eq(routines.id, routine.id));
      return { runId: run.id, status: "CANCELLED", summary: "Cancelled by a person while this run was in flight. Nothing further was sent; what already ran is in its steps." };
    }
    outcome = { runId: run.id, status, summary: storedSummary };
    void notifyChannels(workspaceId, teamId, { kind: "run", title: routine.name, status, summary: storedSummary, agentName, runId: run.id });
    if (manual) {
      // A person pressing Run now neither moves the schedule nor counts toward the fatigue streak.
      await db.update(routines).set({ lastStatus: status, lastRunAt: new Date() }).where(eq(routines.id, routine.id));
      await audit(workspaceId, routine.agentId, "routine.ran", `${routine.name}: ${status.toLowerCase()} (run now)`);
      return outcome;
    }
    // The fatigue rule: one message on the first failure after a success, silence through the
    // streak, and ten in a row switches the routine off — an expired key fires cleanly forever,
    // and only switching off, and saying so, ends it.
    const f = nextFatigue(status, routine.failStreak, true);
    await db.update(routines).set({ lastStatus: status, nextRunAt: nextRun ?? routine.nextRunAt, failStreak: f.streak, ...(f.off ? { enabled: false } : {}) }).where(eq(routines.id, routine.id));
    await audit(workspaceId, routine.agentId, "routine.ran", `${routine.name}: ${status.toLowerCase()}`);
    if (f.message === "first") {
      await db.insert(messages).values({ workspaceId, agentId: routine.agentId, role: "assistant", content: `${routine.name} did not produce an answer: ${storedSummary} This is the first failure since it last worked, so it is reported once. Nine more in a row and the routine switches itself off.`, kind: "message", metadata: { fatigue: "first", routineId: routine.id, runId: run.id, scheduled: true } });
    }
    if (f.message === "final") {
      await db.insert(messages).values({ workspaceId, agentId: routine.agentId, role: "assistant", content: `${routine.name} has failed ${f.streak} runs in a row, so it is switched off and nothing more will fire. Last failure: ${storedSummary} Fix what it needs — a paused seat, a missing key, the daily budget — then switch it back on.`, kind: "message", metadata: { fatigue: "final", routineId: routine.id, runId: run.id, scheduled: true } });
      await audit(workspaceId, routine.agentId, "routine.fatigued", `${routine.name}: switched off after ${f.streak} consecutive failures`);
    }
    return outcome;
  };
  await step(manual ? "Started" : "Claimed", manual ? "Run now" : `${routine.schedule} · ${routine.timezone}`);
  if (missed) await step("Missed the scheduled instant", "The app was closed long enough that at least one interval went by. This one catch-up stands in for the missed runs; the schedule moves to its next occurrence.");
  try {
    const agent = await ownedAgent(workspaceId, routine.agentId);
    agentName = agent.name;
    teamId = agent.teamId;
    await db.update(runs).set({ agentVersionId: await ensureAgentVersion(agent) }).where(eq(runs.id, run.id));
    if (agent.status !== "ACTIVE") return finish("FAILED", `${agent.name} is paused, so the schedule did not run. Resume the agent to continue.`);
    const profile = resolveForAgent(agent.provider, loadProfiles());
    if (!profile.configured) return finish("FAILED", `${profile.label} has no key on this server, so nothing was executed.`);
    if (await overQuota(workspaceId, profile)) return finish("WAITING_FOR_TOOL", `The daily model budget was reached, so this run waited instead of spending more.`);
    const history = await recentTurns(workspaceId, routine.agentId);
    const caps = normaliseCapabilities(agent.capabilities);
    const task = `${routine.description}

(This is a scheduled run of "${routine.name}", not a message from the user. Answer it directly; state anything you could not verify.)`;
    await step("Calling the model", profile.label);
    const peers = await peersOf(workspaceId, agent);
    const response = await requestCompletion({ profile, messages: [{ role: "system", content: await systemPromptFor(workspaceId, agent, peers) }, ...history.filter(m => m.role === "user" || m.role === "assistant").slice(-8).map(m => ({ role: m.role, content: m.content })), { role: "user", content: task }], maxTokens: tokenBudgetFor(caps), stream: false, timeoutMs: requestTimeoutMs() });
    const body = await response.json();
    const answer = completionText(body).trim();
    if (!answer) return finish("FAILED", "The model returned no text.");
    const counted = usageFromJson(body);
    await recordUsage(workspaceId, profile.name, counted?.input ?? estimateTokens(task), counted?.output ?? estimateTokens(answer), Boolean(counted));
    // Spec 46 — the run carries its own tokens, so cost is derivable from stored rows alone.
    await db.update(runs).set({ inputTokens: counted?.input ?? estimateTokens(task), outputTokens: counted?.output ?? estimateTokens(answer) }).where(eq(runs.id, run.id));
    const said = splitReasoning(answer).rest;
    await step("Answered", `${said.length} characters from ${profile.model}`);
    await db.insert(messages).values({ workspaceId, agentId: routine.agentId, role: "assistant", content: answer, kind: "message", metadata: { provider: profile.name, model: profile.model, scheduled: !manual, routineId: routine.id, runId: run.id } });
    await finish("COMPLETED", said ? said.slice(0, 280) : "The model returned reasoning only, so there is no answer to show. The stored message keeps exactly what it produced.");
  } catch (error) {
    await step("Failed", error instanceof Error ? error.message.slice(0, 200) : "unknown error");
    await finish("FAILED", error instanceof Error ? error.message.slice(0, 280) : "The scheduled run failed.");
  }
  return outcome;
}


