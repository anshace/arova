/**
 * Spec 30 — the durable work engine's worker (`npm run worker`). A separate Node process that
 * claims durable jobs from the `jobs` table with `FOR UPDATE SKIP LOCKED` plus a DB-clock lease,
 * executes one job at a time, heartbeats its liveness, and shuts down gracefully. It reuses the
 * runners' execution paths (`executeRoutine`, `runBrief`) so no business logic is duplicated; the
 * `@/` alias is resolved by scripts/worker-loader.mjs because this process runs outside Next.
 *
 * A RUNNING row with a missing/expired lease is uncertain and must be inspected, never blindly
 * replayed. A job's final state is written from what the run actually recorded.
 */
import { config as loadEnv } from "dotenv";

// Next.js loads .env.local over .env for the app; this process runs outside Next, so mirror it here.
loadEnv({ path: ".env.local", quiet: true });
loadEnv({ path: ".env", quiet: true });

import { and, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { db, pool } from "@/db";
import { createQueueHeartbeat, waitForQueuePoll } from "@/lib/queue-heartbeat";
import { readQueueWorkerConfig, QueueWorkerConfigError, type QueueWorkerConfig } from "@/lib/queue-worker-config";
import { checkDatabaseSchema, createReadinessProbe } from "@/lib/schema-readiness";
import { agents, approvals, attentionItems, channelConnections, channels, credentials, digests, evalSuites, evalTasks, events, goals, jobs, messages, modelUsage, routines, suiteRuns, teams, triggers, watches, workerHeartbeats, workspaces as workspacesTable } from "@/db/schema";
import { collectEvalDigestEvidence, EVAL_DIGEST_HISTORY_LIMIT } from "@/lib/eval-digest";
import { afterFailure, backoffMs, leaseUntil, retentionCutoff, workerIsStale, type JobStatus } from "@/lib/jobs";
import { decryptSecret } from "@/lib/credentials";
import { slackApiBase } from "@/lib/channels/slack";
import { assertFetchableUrl, parseAllowlist, truncateOutput } from "@/lib/policy";
import { attentionDecision, evaluateCondition, watchDedupeKey, watchFailure } from "@/lib/goals";
import { webFetch } from "@/lib/web-fetch";
import { nextRunAt } from "@/lib/scheduler";
import { resolveLead } from "@/lib/channel";
import { runSuiteTasks, type SuiteStatus } from "@/lib/suite";
import { finishQueuedSuitePreflightFailure, persistQueuedSuiteEvidence, queuedSuiteClaimCurrent, queuedSuiteReference } from "@/lib/queue-suite-evidence";
import { executeEvalTask } from "@/lib/eval-runner";
import { systemPromptFor } from "@/lib/board-core";
import { resolveForAgent, loadProfiles } from "@/lib/model-gateway";
import { executeRoutine } from "@/lib/routine-runner";
import { renderDigest } from "@/lib/digest";
import { realActionableApprovalAt } from "@/lib/approval-query";
import { sendPush } from "@/lib/push";
import { deliverToChannel } from "@/lib/channels";
import { recordDelivery, vaultAuthorization as vaultAuthForDelivery } from "@/lib/board-core";
import { runBrief } from "@/lib/brief-runner";

// Reject unsafe explicit values before advertising heartbeat, claiming jobs or any retention sweep.
let config: QueueWorkerConfig;
try {
  config = readQueueWorkerConfig();
} catch (error) {
  console.error("Queue worker startup refused: " + (error instanceof QueueWorkerConfigError ? error.message : "invalid numeric configuration."));
  process.exit(1);
}
const { concurrency, pollMs, leaseMs, retentionEventsDays, retentionUsageDays, retentionSweepMs } = config;
const workerId = `worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

type JobRow = typeof jobs.$inferSelect;

/**
 * The claim returns raw Postgres columns (`RETURNING jobs.*`), so the row is mapped here once —
 * a missed mapping shows up as an undefined workspaceId, which is a NOT NULL violation on the
 * first write, not a silent bug.
 */
type RawJob = { id: string; workspace_id: string; kind: string; subject_id: string | null; payload: Record<string, unknown>; status: string; attempts: number; max_attempts: number; run_at: Date; lease_until: Date | null; worker_id: string | null; run_id: string | null; last_error: string | null; idempotency_key: string | null; created_by: string | null; created_at: Date; updated_at: Date };

const toJob = (r: RawJob): JobRow => ({
  id: r.id, workspaceId: r.workspace_id, kind: r.kind, subjectId: r.subject_id, payload: r.payload,
  status: r.status, attempts: r.attempts, maxAttempts: r.max_attempts, runAt: r.run_at, leaseUntil: r.lease_until,
  workerId: r.worker_id, runId: r.run_id, lastError: r.last_error, idempotencyKey: r.idempotency_key,
  createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
});

/**
 * The claim: one UPDATE, one locked subquery. `SKIP LOCKED` means two workers racing for the same
 * job each lock a different row or walk away empty. Only QUEUED and RETRYING rows may be claimed;
 * an expired RUNNING lease could already have performed an external action, so it is not reclaimed.
 * A paused workspace's
 * jobs wait: the join on `paused_at IS NULL` is the pause, not a flag check in this loop.
 */
const claimSql = sql`
  UPDATE jobs SET
    status = 'RUNNING',
    attempts = jobs.attempts + 1,
    worker_id = ${workerId},
    lease_until = now() + make_interval(secs => ${leaseMs / 1000}),
    updated_at = now()
  WHERE jobs.id = (
    SELECT jobs.id FROM jobs
    JOIN workspaces ON workspaces.id = jobs.workspace_id AND workspaces.paused_at IS NULL
    WHERE jobs.status IN ('QUEUED', 'RETRYING')
      AND jobs.run_at <= now()
      AND (jobs.lease_until IS NULL OR jobs.lease_until < now())
    ORDER BY jobs.run_at ASC
    LIMIT 1
    FOR UPDATE OF jobs SKIP LOCKED
  )
  RETURNING jobs.*`;

async function heartbeat() {
  await db.insert(workerHeartbeats).values({ id: workerId, pid: process.pid, lastSeenAt: new Date() })
    .onConflictDoUpdate({ target: workerHeartbeats.id, set: { lastSeenAt: new Date(), pid: process.pid } });
}

/**
 * Close the job from what the run recorded, never from what was hoped. Only the lease holder may
 * finalize (the `RUNNING` and worker ID predicates), so another worker cannot overwrite it. A budget
 * stop (WAITING_FOR_TOOL) retries with backoff; every other failure follows the retry policy and
 * dead-letters as FAILED once attempts run out. Returns the job's final status so a caller that
 * delivers outward can speak once, on the outcome — not once per attempt.
 */
async function finalize(job: JobRow, outcome: { status: string; runId?: string } | null, error?: unknown): Promise<JobStatus> {
  let status: JobStatus;
  let runAt: Date | undefined;
  let lastError: string | undefined;
  if (error) {
    const verdict = afterFailure(job.attempts, job.maxAttempts);
    status = verdict.status;
    if (verdict.status === "RETRYING") runAt = new Date(Date.now() + backoffMs(job.attempts));
    lastError = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  } else if (!outcome) {
    status = "FAILED";
    lastError = "The job produced no outcome.";
  } else if (outcome.status === "COMPLETED") {
    status = "SUCCEEDED";
  } else if (outcome.status === "CANCELLED") {
    status = "CANCELLED";
  } else if (outcome.status === "WAITING_FOR_TOOL") {
    // The daily budget stopped the run; try again later rather than declaring it dead on attempt one.
    const verdict = afterFailure(job.attempts, job.maxAttempts);
    status = verdict.status;
    if (verdict.status === "RETRYING") runAt = new Date(Date.now() + backoffMs(job.attempts));
    lastError = "The daily model budget stopped this run.";
  } else {
    const verdict = afterFailure(job.attempts, job.maxAttempts);
    status = verdict.status;
    if (verdict.status === "RETRYING") runAt = new Date(Date.now() + backoffMs(job.attempts));
    lastError = `The run ended ${outcome.status.toLowerCase()}.`;
  }
  await db.update(jobs).set({
    status,
    ...(runAt ? { runAt } : {}),
    ...(outcome?.runId ? { runId: outcome.runId } : {}),
    // A success clears a previous attempt's error — the row should not mourn a failure it recovered from.
    lastError: status === "SUCCEEDED" ? null : lastError,
    leaseUntil: null,
    updatedAt: new Date(),
  }).where(and(eq(jobs.id, job.id), eq(jobs.status, "RUNNING"), eq(jobs.workerId, workerId)));
  if (status !== "SUCCEEDED") console.error(`job ${job.id} (${job.kind}) → ${status}${lastError ? `: ${lastError}` : ""}`);
  return status;
}

/**
 * While a job executes, renew the recorded lease on an interval. An expired lease is an uncertainty
 * signal rather than proof that the worker or external action ended.
 */
function renewLeaseWhileRunning(jobId: string): NodeJS.Timeout {
  const renew = async () => {
    try {
      await db.update(jobs).set({ leaseUntil: leaseUntil(new Date(), leaseMs), updatedAt: new Date() })
        .where(and(eq(jobs.id, jobId), eq(jobs.status, "RUNNING"), eq(jobs.workerId, workerId)));
    } catch (error) {
      console.error(`lease renewal failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const timer = setInterval(renew, Math.min(60_000, Math.max(5_000, leaseMs / 4)));
  timer.unref?.();
  return timer;
}

async function execute(job: JobRow) {
  const renewTimer = renewLeaseWhileRunning(job.id);
  try {
    if (job.kind === "routine" || job.kind === "manual_run") {
      const routineId = (job.payload as { routineId?: string }).routineId ?? job.subjectId;
      if (!routineId) throw new Error("The job names no routine.");
      const [routine] = await db.select().from(routines).where(eq(routines.id, routineId)).limit(1);
      if (!routine) throw new Error("The routine this job was for no longer exists.");
      // Re-read the routine fresh: a schedule edited between enqueue and claim is the one honoured.
      const nextRun = job.kind === "manual_run"
        ? nextRunAt(routine.schedule, routine.timezone, new Date())
        : routine.nextRunAt;
      const manual = job.kind === "manual_run"
        ? { idempotencyKey: (job.payload as { key?: string }).key ?? `job:${job.id}` }
        : undefined;
      const outcome = await executeRoutine(job.workspaceId, routine, new Date(), nextRun, manual);
      const finalStatus = await finalize(job, outcome);
      // The tick marked the routine QUEUED when it enqueued this job; a dead-lettered or cancelled
      // attempt must not leave it saying QUEUED forever — the routine row carries the outcome.
      if (["FAILED", "TIMED_OUT", "CANCELLED"].includes(finalStatus)) {
        await db.update(routines).set({ lastStatus: finalStatus }).where(eq(routines.id, routine.id));
      }
    } else if (job.kind === "trigger_brief") {
      const payload = job.payload as { triggerId?: string; teamId?: string; label?: string; text?: string; key?: string; slack?: { connectionId: string; channel: string; threadTs: string | null } };
      if (!payload.teamId || !payload.text) throw new Error("The job is missing its organisation or its text.");
      const [team] = await db.select().from(teams).where(eq(teams.id, payload.teamId)).limit(1);
      if (!team) throw new Error("The organisation this trigger belonged to no longer exists.");
      const seats = await db.select().from(agents).where(and(eq(agents.workspaceId, job.workspaceId), eq(agents.teamId, team.id), eq(agents.status, "ACTIVE"), sql`${agents.deletedAt} IS NULL`)).orderBy(agents.createdAt);
      const lead = resolveLead(seats, team.leadAgentId);
      if (!lead) throw new Error(`${team.name} has no active seats, so there is nobody to brief.`);
      // The same code path a browser brief uses: a trigger passes a no-op sink and a never-closed
      // answer, and the idempotency key makes a retried attempt return the run already on record.
      const outcome = await runBrief(job.workspaceId, team, lead, payload.text, () => {}, () => false, "trigger", undefined, payload.key ?? `job:${job.id}`);
      // The cooldown runs from the end of the work, not its start — the request path already gated
      // the fire; this refresh keeps a slow brief from letting the next webhook straight through.
      if (payload.triggerId) await db.update(triggers).set({ lastFiredAt: new Date() }).where(eq(triggers.id, payload.triggerId));
      const finalStatus = await finalize(job, outcome);
      // Spec 35 — the report is a projection: ONE post into the mention's thread, spoken on the
      // terminal outcome only (a RETRYING attempt says nothing; its successor will). A failed
      // delivery is logged, never silently swallowed, and the brief's own record stands either way.
      if (payload.slack && finalStatus !== "RETRYING") {
        try {
          const [connection] = await db.select().from(channelConnections).where(eq(channelConnections.id, payload.slack.connectionId)).limit(1);
          if (connection) {
            const sealed = JSON.parse(decryptSecret(connection.envelope, process.env.CREDENTIAL_ENCRYPTION_KEY)) as { botToken?: string };
            if (sealed.botToken) {
              // The Slack API answers 200 with ok:false on an auth refusal — that is a failed
              // delivery and it is logged as one, never swallowed.
              const res = await fetch(`${slackApiBase()}/chat.postMessage`, {
                method: "POST",
                headers: { "content-type": "application/json", authorization: `Bearer ${sealed.botToken}` },
                body: JSON.stringify({
                  channel: payload.slack.channel,
                  thread_ts: payload.slack.threadTs ?? undefined,
                  text: `${team.name} · ${outcome.status.toLowerCase()} — ${outcome.summary.slice(0, 500)}`,
                }),
                signal: AbortSignal.timeout(10_000),
              });
              const ack = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
              if (!res.ok || ack.ok === false) console.error(`slack delivery refused: HTTP ${res.status}${ack.error ? ` (${ack.error})` : ""}`);
              else console.log(`slack report delivered to ${payload.slack.channel}${payload.slack.threadTs ? ` (thread ${payload.slack.threadTs})` : ""}`);
            }
          }
        } catch (error) {
          console.error(`slack delivery failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } else if (job.kind === "inbox_message") {
      // Spec 55 — the seat answers its own inbox through the same reply path as chat (unary):
      // no key on the server means the honest local notice is stored, never silence.
      const payload = job.payload as { agentId?: string };
      const agentRef = payload.agentId ?? job.subjectId;
      if (!agentRef) throw new Error("The job names no seat.");
      const [agent] = await db.select().from(agents).where(eq(agents.id, agentRef)).limit(1);
      if (!agent || agent.status !== "ACTIVE") { await finalize(job, { status: "COMPLETED" }); return; }
      const { buildReply } = await import("@/lib/chat-runner");
      const { recentTurns } = await import("@/lib/board-core");
      const reply = await buildReply(job.workspaceId, agent, await recentTurns(job.workspaceId, agent.id));
      await db.insert(messages).values({ workspaceId: job.workspaceId, agentId: agent.id, role: "assistant", ...reply });
      await finalize(job, { status: "COMPLETED" });
    } else if (job.kind === "eval_suite") {
      // Spec 54 — the suite's terminal aggregate and job completion are one durable write.
      // Once prompt assembly or task execution may have persisted evidence or attempted a
      // model request, do not send an uncertain failure through the generic job retry path.
      const claim = { jobId: job.id, workspaceId: job.workspaceId, workerId, attempt: job.attempts };
      let evidencePossible = false;
      try {
        if (!await queuedSuiteClaimCurrent(db, claim)) return;
        const suiteRef = queuedSuiteReference(job.subjectId, job.payload?.suiteId);
        const [suite] = suiteRef ? await db.select().from(evalSuites).where(and(
          eq(evalSuites.id, suiteRef), eq(evalSuites.workspaceId, job.workspaceId),
        )).limit(1) : [];
        const [agent] = suite ? await db.select().from(agents).where(and(
          eq(agents.id, suite.agentId), eq(agents.workspaceId, job.workspaceId), isNull(agents.deletedAt),
        )).limit(1) : [];
        if (!suite || !agent) {
          // The terminal write may have committed even if its acknowledgment is lost.
          evidencePossible = true;
          await finishQueuedSuitePreflightFailure(db, claim, job.maxAttempts, "unavailable");
          return;
        }
        const tasks = (await db.select().from(evalTasks).where(and(eq(evalTasks.workspaceId, job.workspaceId), eq(evalTasks.agentId, suite.agentId))))
          .filter(t => suite.taskIds.includes(t.id))
          .sort((a, b) => suite.taskIds.indexOf(a.id) - suite.taskIds.indexOf(b.id));
        const expectedTaskCount = suite.taskIds.length, availableTaskCount = tasks.length;
        const startedAt = new Date();
        let counts = { passed: 0, failed: 0, skipped: 0, errored: 0, modelCalls: 0 };
        let status: SuiteStatus = "COMPLETE";
        const profile = resolveForAgent(agent.provider, loadProfiles());
        if (!profile || !profile.configured || profile.name === "local" || !tasks.length) {
          status = "SKIPPED";
          counts = { ...counts, skipped: tasks.length };
        } else {
          if (!await queuedSuiteClaimCurrent(db, claim)) return;
          // Prompt assembly can write skill usage; every task can persist evidence even
          // without a confirmed provider response. Neither is safe to replay blindly.
          evidencePossible = true;
          const system = await systemPromptFor(job.workspaceId, agent, []);
          const outcome = await runSuiteTasks(tasks, suite.callCeiling, async task => {
            if (!await queuedSuiteClaimCurrent(db, claim)) throw new Error("Scheduled suite ownership changed.");
            return (await executeEvalTask({ workspaceId: job.workspaceId, task, agent, profile, system })).outcome;
          });
          counts = outcome.counts;
          status = outcome.status;
        }
        evidencePossible = true;
        const result = await persistQueuedSuiteEvidence(db, claim, {
          suiteId: suite.id, agentId: agent.id, status, counts, expectedTaskCount, availableTaskCount, startedAt, finishedAt: new Date(),
        });
        if (result === "suite-unavailable") console.error("Scheduled suite completion could not be recorded; inspect the uncertain queue job.");
      } catch {
        if (evidencePossible) {
          // Leave the durable outcome as observed in the DB. A failed or unacknowledged
          // commit is not proof of rollback, and an expired RUNNING job is not reclaimed.
          console.error("Scheduled suite evidence could not be confirmed; inspect the uncertain queue job.");
        } else {
          try {
            await finishQueuedSuitePreflightFailure(db, claim, job.maxAttempts, "preflight");
          } catch {
            console.error("Scheduled suite preflight outcome could not be confirmed; inspect the queue job.");
          }
        }
      }
    } else if (job.kind === "channel_retry") {
      // Spec 49 — the durable second chance for a failed delivery. The job's own retry/backoff
      // policy is the schedule; three dead attempts land in the ledger and the digest.
      const payload = job.payload as { channelId?: string; event?: { kind: string; title: string; status: string; summary: string }; botTokenLabel?: string | null };
      const [channel] = payload.channelId ? await db.select().from(channels).where(eq(channels.id, payload.channelId)).limit(1) : [];
      if (!channel || !channel.enabled) { await finalize(job, { status: "COMPLETED" }); return; }
      const event = payload.event ? { ...payload.event, kind: payload.event.kind as "run" | "approval" | "test" | "digest" } : null;
      if (!event) { await finalize(job, null, new Error("The retry job carries no event.")); return; }
      const botToken = channel.kind === "telegram" && channel.credentialLabel ? await vaultAuthorizationSafe(job.workspaceId, channel.credentialLabel) : undefined;
      let smtpConfig;
      if (channel.kind === "email" && channel.credentialLabel) {
        try {
          const [credRow] = await db.select().from(credentials).where(and(eq(credentials.workspaceId, job.workspaceId), eq(credentials.label, channel.credentialLabel))).limit(1);
          smtpConfig = credRow ? JSON.parse(decryptSecret(credRow.envelope, process.env.CREDENTIAL_ENCRYPTION_KEY)) as import("@/lib/smtp.ts").SmtpConfig : undefined;
        } catch { smtpConfig = undefined; }
      }
      const out = await deliverToChannel(channel, event, { botToken, smtpConfig });
      await recordDelivery(job.workspaceId, channel, event, out);
      await finalize(job, out.ok ? { status: "COMPLETED" } : null, out.ok ? undefined : new Error(out.detail.slice(0, 200)));
    } else if (job.kind === "digest") {
      // Spec 44 — the proactive digest: model-free by construction, so it ships with or without a
      // model key. Facts come from stored rows; delivery goes through the same channel contract as
      // run reports; a workspace with no channel yet records an honest skip.
      const payload = job.payload as { digestId?: string };
      const digestRef = payload.digestId ?? job.subjectId;
      if (!digestRef) throw new Error("The job names no digest.");
      const [digest] = await db.select().from(digests).where(eq(digests.id, digestRef)).limit(1);
      if (!digest || !digest.enabled) {
        await finalize(job, { status: "COMPLETED" });
        return;
      }
      const [ws] = await db.select().from(workspacesTable).where(eq(workspacesTable.id, job.workspaceId)).limit(1);
      const openAttention = await db.select().from(attentionItems)
        .where(and(eq(attentionItems.workspaceId, job.workspaceId), eq(attentionItems.status, "open")))
        .orderBy(desc(attentionItems.severity), desc(attentionItems.createdAt)).limit(8);
      const pausedWatches = await db.select().from(watches)
        .where(and(eq(watches.workspaceId, job.workspaceId), eq(watches.enabled, false), sql`${watches.failStreak} >= 3`)).limit(5);
      const pausedGoals = await db.select().from(goals)
        .where(and(eq(goals.workspaceId, job.workspaceId), eq(goals.status, "paused"))).limit(5);
      const deadLettered = await db.select().from(jobs)
        .where(and(eq(jobs.workspaceId, job.workspaceId), eq(jobs.status, "FAILED"), digest.lastSentAt ? gt(jobs.updatedAt, digest.lastSentAt) : sql`true`))
        .orderBy(desc(jobs.updatedAt)).limit(5);
      const [{ pendingCount }] = await db.select({ pendingCount: sql<number>`count(*)::int` }).from(jobs)
        .where(and(eq(jobs.workspaceId, job.workspaceId), inArray(jobs.status, ["QUEUED", "RETRYING"])));
      const [beat] = await db.select({ lastSeenAt: workerHeartbeats.lastSeenAt }).from(workerHeartbeats).orderBy(desc(workerHeartbeats.lastSeenAt)).limit(1);
      // Spec 54 — keep the most recent observed suite run, even when it has no scored evidence.
      const history = await db.select().from(suiteRuns).where(eq(suiteRuns.workspaceId, job.workspaceId)).orderBy(desc(suiteRuns.startedAt)).limit(EVAL_DIGEST_HISTORY_LIMIT);
      const suiteNames = new Map((await db.select({ id: evalSuites.id, name: evalSuites.name }).from(evalSuites).where(eq(evalSuites.workspaceId, job.workspaceId))).map(s => [s.id, s.name]));
      const evalEvidence = collectEvalDigestEvidence(history, suiteNames, process.env.EVAL_GATE_MIN_PASS);
      const [approvalCount] = await db.select({ count: sql<number>`count(*)::int` }).from(approvals)
        .where(realActionableApprovalAt(job.workspaceId));
      const facts = {
        pendingApprovals: Number(approvalCount?.count ?? 0),
        attention: openAttention.map(a => ({ title: a.title, severity: a.severity, body: a.body })),
        paused: [
          ...pausedWatches.map(w => ({ kind: "watch" as const, title: w.title, why: w.lastError ? `paused after ${w.failStreak} failures: ${w.lastError.slice(0, 80)}` : `paused after ${w.failStreak} failures` })),
          ...pausedGoals.map(g => ({ kind: "goal" as const, title: g.title, why: "paused by a person" })),
        ],
        deadLettered: deadLettered.map(j => ({ kind: j.kind, lastError: j.lastError })),
        queue: { workerLive: !workerIsStale(beat?.lastSeenAt ?? null, new Date()), pending: Number(pendingCount) },
        evalEvidence,
        sinceLabel: digest.lastSentAt ? digest.lastSentAt.toISOString().slice(0, 10) : null,
      };
      const text = renderDigest(ws?.name ?? "workspace", facts, new Date());
      if (!digest.channelId) {
        await db.insert(events).values({ workspaceId: job.workspaceId, agentId: null, type: "digest.skipped", detail: "No channel chosen for the digest — set one in Automations › Goals." });
        await finalize(job, { status: "COMPLETED" });
        return;
      }
      const [channel] = await db.select().from(channels).where(and(eq(channels.id, digest.channelId), eq(channels.workspaceId, job.workspaceId))).limit(1);
      if (!channel || !channel.enabled) {
        await db.insert(events).values({ workspaceId: job.workspaceId, agentId: null, type: "digest.skipped", detail: "The digest's channel is gone or disabled." });
        await finalize(job, { status: "COMPLETED" });
        return;
      }
      const event = { kind: "digest" as const, title: "Morning digest", status: "SENT", summary: text };
      // Spec 53/49 — vault-backed channels need their credentials resolved here too: the SMTP
      // envelope for email, the bot token for telegram.
      let smtpConfig;
      if (channel.kind === "email" && channel.credentialLabel) {
        try {
          const [credRow] = await db.select().from(credentials).where(and(eq(credentials.workspaceId, job.workspaceId), eq(credentials.label, channel.credentialLabel))).limit(1);
          smtpConfig = credRow ? JSON.parse(decryptSecret(credRow.envelope, process.env.CREDENTIAL_ENCRYPTION_KEY)) as import("@/lib/smtp.ts").SmtpConfig : undefined;
        } catch { smtpConfig = undefined; }
      }
      const botToken = channel.kind === "telegram" && channel.credentialLabel ? await vaultAuthorizationSafe(job.workspaceId, channel.credentialLabel) : undefined;
      const out = await deliverToChannel(channel, event, { botToken, smtpConfig });
      await recordDelivery(job.workspaceId, channel, event, out);
      await db.update(digests).set({ lastSentAt: new Date() }).where(eq(digests.id, digest.id));
      await db.insert(events).values({ workspaceId: job.workspaceId, agentId: null, type: "digest.sent", detail: out.ok ? `delivered to ${channel.name}` : `delivery to ${channel.name} failed: ${out.detail.slice(0, 100)}` });
      await finalize(job, out.ok ? { status: "COMPLETED" } : null, out.ok ? undefined : new Error(`digest delivery failed: ${out.detail.slice(0, 120)}`));
    } else if (job.kind === "watch_check") {
      // Spec 36b: one observation through the fetch policy. The watch row carries the outcome —
      // hash, evidence, failure ladder — so the attention item, when one fires, always has evidence.
      const payload = job.payload as { watchId?: string };
      const watchRef = payload.watchId ?? job.subjectId;
      if (!watchRef) throw new Error("The job names no watch.");
      const [watch] = await db.select().from(watches).where(eq(watches.id, watchRef)).limit(1);
      if (!watch || !watch.enabled) {
        await finalize(job, { status: "COMPLETED" });
        return;
      }
      try {
        // The allow-list decision is the workspace's own policy; the fetch itself runs through the
        // same hardened web_fetch the tools use (https only, resolved-IP checks, capped body).
        assertFetchableUrl(watch.url, parseAllowlist(process.env.TOOL_ALLOWED_HOSTS));
        const fetched = await webFetch(watch.url);
        if (!fetched.ok) throw new Error(fetched.error);
        const observation = truncateOutput(fetched.output, 4000);
        const verdict = evaluateCondition(watch.condition, watch.comparator, observation, watch.lastHash);
        await db.update(watches).set({
          lastHash: verdict.hash,
          lastObservation: observation.slice(0, 300),
          lastCheckedAt: new Date(),
          // nextCheckAt was already advanced by the tick's claim; a successful check does not move it.
          failStreak: 0,
          lastError: null,
        }).where(eq(watches.id, watch.id));
        if (verdict.met) {
          const dedupeKey = watchDedupeKey(watch.id, watch.condition, verdict.hash);
          const [existing] = await db.select({ status: attentionItems.status }).from(attentionItems).where(and(eq(attentionItems.workspaceId, job.workspaceId), eq(attentionItems.kind, "watch_change"), eq(attentionItems.dedupeKey, dedupeKey))).limit(1);
          const decision = attentionDecision(existing ? { status: existing.status as "open" } : undefined);
          if (decision === "insert") {
            await db.insert(attentionItems).values({
              workspaceId: job.workspaceId, kind: "watch_change", severity: "attention",
              title: `${watch.title}: ${watch.condition === "changed" ? "the page changed" : `condition met (${watch.condition})`}`,
              body: observation.slice(0, 300),
              evidence: { watchId: watch.id, url: fetched.url, excerpt: observation.slice(0, 200), jobId: job.id },
              dedupeKey,
            });
            await db.insert(events).values({ workspaceId: job.workspaceId, agentId: null, type: "watch.fired", detail: `${watch.title} (${watch.condition})` });
          } else {
            await db.update(attentionItems).set({ lastSeenAt: new Date() }).where(and(eq(attentionItems.workspaceId, job.workspaceId), eq(attentionItems.kind, "watch_change"), eq(attentionItems.dedupeKey, dedupeKey)));
          }
        }
        await finalize(job, { status: "COMPLETED" });
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        // Spec 36d: the failure ladder lives on the watch, not the job — the schedule re-enqueues;
        // the job records, messages once, and pauses the watch on the third consecutive failure.
        const failure = watchFailure(watch.failStreak);
        await db.update(watches).set({
          lastCheckedAt: new Date(),
          lastError: why.slice(0, 300),
          failStreak: failure.streak,
          nextCheckAt: failure.pause ? null : new Date(Date.now() + backoffMs(failure.streak)),
          enabled: !failure.pause,
        }).where(eq(watches.id, watch.id));
        if (failure.message === "first") {
          await db.insert(attentionItems).values({
            workspaceId: job.workspaceId, kind: "system", severity: "attention",
            title: `${watch.title} is failing`,
            body: `The watch failed for the first time since it last worked: ${why.slice(0, 200)} It retries with backoff; three in a row pause it.`,
            evidence: { watchId: watch.id, url: watch.url, error: why.slice(0, 200), jobId: job.id },
            dedupeKey: `${watch.id}:failure:${new Date().toISOString().slice(0, 10)}`,
          });
        }
        if (failure.message === "final") {
          await db.insert(attentionItems).values({
            workspaceId: job.workspaceId, kind: "system", severity: "urgent",
            title: `${watch.title} is paused after ${failure.streak} failures`,
            body: `Last failure: ${why.slice(0, 200)} Fix what it needs and switch it back on.`,
            evidence: { watchId: watch.id, url: watch.url, error: why.slice(0, 200) },
            dedupeKey: `${watch.id}:paused`,
          });
          await db.insert(events).values({ workspaceId: job.workspaceId, agentId: null, type: "watch.paused", detail: `${watch.title}: paused after ${failure.streak} failures` });
          void sendPush(job.workspaceId, { title: `${watch.title} paused`, body: `${failure.streak} failures in a row. Last error: ${why.slice(0, 100)}`, url: "/" });
        }
        await finalize(job, { status: "COMPLETED" });
      }
    } else {
      await finalize(job, null, new Error(`Unknown job kind: ${job.kind}`));
    }
  } catch (error) {
    await finalize(job, null, error);
  } finally {
    clearInterval(renewTimer);
  }
}

/**
 * Spec 33b — the retention sweep, opt-in per deployment (0 = off, the default). Events and usage
 * rows older than their policy are deleted; the sweep logs what it removed. It never touches
 * messages, runs or memories: those keep forever until a per-workspace policy exists (spec 33b's
 * archive-first design), because deletion here is irreversible.
 */
async function retentionSweep() {
  // Spec 47 — a workspace's own retention columns are the policy; env is only the fallback.
  const workspaces = await db.select().from(workspacesTable);
  const sweepCutoffs: [string, Date, () => Promise<unknown>][] = [];
  for (const ws of workspaces) {
    const eventCutoff = retentionCutoff(new Date(), ws.retentionEventsDays ?? retentionEventsDays);
    if (eventCutoff) sweepCutoffs.push([`events · ${ws.name}`, eventCutoff, () => db.delete(events).where(and(eq(events.workspaceId, ws.id), lt(events.createdAt, eventCutoff)))]);
    const usageCutoff = retentionCutoff(new Date(), ws.retentionUsageDays ?? retentionUsageDays);
    if (usageCutoff) sweepCutoffs.push([`usage · ${ws.name}`, usageCutoff, () => db.delete(modelUsage).where(and(eq(modelUsage.workspaceId, ws.id), lt(modelUsage.day, usageCutoff.toISOString().slice(0, 10))))]);
  }
  for (const [what, cutoff, run] of sweepCutoffs) {
    try {
      const gone = await run();
      void gone;
      console.log(`retention: swept ${what} older than ${cutoff.toISOString()}`);
    } catch (error) {
      console.error(`retention sweep (${what}) failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
let lastSweepAt = 0;

async function loop() {
  while (running) {
    let job: JobRow | undefined;
    try {
      const result = await db.execute(claimSql);
      const raw = (result as unknown as { rows: RawJob[] }).rows[0];
      if (raw) job = toJob(raw);
    } catch (error) {
      console.error(`claim failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!job) {
      if (!running) break;
      if (Date.now() - lastSweepAt >= retentionSweepMs) {
        lastSweepAt = Date.now();
        await retentionSweep();
      }
      await waitForQueuePoll(pollMs, shutdown.signal);
      continue;
    }
    console.log(`claimed ${job.kind} ${job.id} (attempt ${job.attempts}/${job.maxAttempts})`);
    await execute(job);
  }
}

let running = true;
const shutdown = new AbortController();
const heartbeatMonitor = createQueueHeartbeat(heartbeat, async () => {
  // The row is ephemeral process presence, not a job/run record. Never remove another worker.
  await db.delete(workerHeartbeats).where(eq(workerHeartbeats.id, workerId));
});
function requestStop(graceful: boolean) {
  if (!running) return;
  running = false;
  shutdown.abort();
  void heartbeatMonitor.stop(graceful);
}
process.on("SIGINT", () => requestStop(true));
process.on("SIGTERM", () => requestStop(true));

/** The vault read for a retry delivery, degraded to undefined when the key or row is absent. */
function vaultAuthorizationSafe(workspaceId: string, label: string): Promise<string | undefined> {
  return vaultAuthForDelivery(workspaceId, label).then(t => t?.replace(/^Bearer /, "")).catch(() => undefined);
}

try {
  // The Compose DB check only covers a few baseline tables. Refuse intake on an incomplete
  // schema even when PostgreSQL is reachable; use the same bounded, redacted probe as /api/ready.
  const ready = await createReadinessProbe(checkDatabaseSchema)();
  if (running && !ready) {
    console.error("Queue worker startup refused: database schema is not ready. Verify the database and applicable migrations before starting the worker.");
    process.exitCode = 1;
    requestStop(false);
  } else if (running) {
    console.log(`${workerId} polling every ${pollMs}ms, concurrency ${concurrency}, lease ${leaseMs}ms`);
    await heartbeatMonitor.start();
    // A failing consumer retires intake and wakes idle peers; wait for already claimed work to drain.
    const consumers = Array.from({ length: concurrency }, async () => {
      try { await loop(); }
      catch (error) { requestStop(false); throw error; }
    });
    const settled = await Promise.allSettled(consumers);
    const failed = settled.find(result => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    console.log(`${workerId} consumer loops drained`);
  }
} catch (error) {
  requestStop(false);
  console.error(`worker crashed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await heartbeatMonitor.stop(false);
  await pool.end().catch(() => {});
}
