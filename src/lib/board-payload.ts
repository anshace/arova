import { and, desc, eq, getTableColumns, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { db } from "@/db";
import { agents, approvals, attentionItems, channelConnections, channelDeliveries, connections, credentials, delegations, digests, evalResults, evalSuites, evalTasks, events, goals, jobs, memories, messages, researchFindings, researchProjects, researchSources, routines, runSteps, runs, sandboxes, schedulerHeartbeats, skillVersions, skills, suiteRuns, teams, triggers, watches, workerHeartbeats, workspaces } from "@/db/schema";
import { sandboxProvider } from "@/lib/sandbox";
import { redactTarget } from "@/lib/channels";
import { WORKER_STALE_MS, workerIsStale } from "@/lib/jobs";
import { stalledJobPredicate, queueStatusCounts } from "@/lib/queue-status-sql";
import { observedRunOwner } from "./queue-run-ownership.ts";
import { countLongRunningRuns, longRunningRunPredicateAt } from "@/lib/run-age-observation";
import { parseAllowlist } from "@/lib/policy";
import { buildRegistry, type RegistryStats } from "@/lib/registry";
import { loadProfiles, modelSelections, type ProviderProfile } from "@/lib/model-gateway";
import { normaliseCapabilities, unavailableReason } from "@/lib/tools";
import { alwaysOn, cronState, driverState, schedulerIntervalSeconds, workerEnabled } from "@/lib/worker-config";
import { loadAuthProviders } from "@/lib/auth-providers";
import { listPeople, readActor, type Actor } from "@/lib/auth-sessions";
import { listAuthenticatedWorkspaces } from "@/lib/auth-restore-lifecycle";
import { suitePassRate } from "@/lib/suite";
import { summariseEvalTotals } from "@/lib/evals";
import { dailyCallLimit, num, usageToday } from "@/lib/budget";
import { cookieName, maxDelegations } from "@/lib/board-core";
import { boardChannelRows, boardInboxRows, inboundTokenForBoard, mayRevealInboundCredentials } from "@/lib/board-inbound-credentials";
import { costUsd, parsePricing } from "@/lib/cost";
import { effectiveApprovalStatus } from "@/lib/approval-state";
import { realActionableApprovalAt } from "@/lib/approval-query";

/** What the browser may know about a provider: never the key, and never the raw base URL. */
function publicProfiles(profiles: ProviderProfile[]) {
  return profiles.map(p => ({ name: p.name, label: p.label, model: p.model, configured: p.configured, builtIn: p.builtIn, modelPinned: Boolean(p.modelPinned), maxContextTokens: p.maxContextTokens }));
}

/** The board payload: one read of everything the workbench renders. No request state lives here. */
export async function board(workspaceId: string, requestActor?: Actor | null) {
  const [record] = await db.select({ workspace: workspaces, approvalClockMs: sql<number>`(extract(epoch from statement_timestamp()) * 1000)::float8` })
    .from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!record) throw new Error("Workspace not found.");
  const workspace = record.workspace;
  const actor = requestActor === undefined ? await readActor() : requestActor;
  const requireSignin = process.env.REQUIRE_SIGNIN === "1";
  // For demo access, require the actual matching workspace cookie; an unbound/null actor alone
  // never grants credentials. A previously bound actor is rechecked only if initially eligible.
  const demoWorkspaceId = !actor && !requireSignin ? (await cookies()).get(cookieName)?.value ?? null : null;
  const initiallyEligible = mayRevealInboundCredentials(workspaceId, actor, actor, requireSignin, demoWorkspaceId);
  const activeActor = initiallyEligible && requestActor !== undefined ? await readActor() : actor;
  const revealInboundCredentials = mayRevealInboundCredentials(workspaceId, actor, activeActor, requireSignin, demoWorkspaceId);
  const profiles = loadProfiles();
  // All approval displays and aggregates use one database-clock snapshot. Expiry is a view state, not a write.
  const approvalNow = new Date(record.approvalClockMs);
  const longRunningPredicate = longRunningRunPredicateAt(approvalNow);
  const pendingApprovalFilter = realActionableApprovalAt(workspaceId, approvalNow);
  // The message window is the newest rows; older history stays in Postgres and opens through the
  // loadEarlier action. The completed-runs total is counted in SQL over ALL rows, so windowing the
  // payload never changes a number the board claims.
  const MESSAGE_WINDOW = 200, RUN_WINDOW = 60, STEP_WINDOW = 300, APPROVAL_WINDOW = 60;
  const [agentList, messagePage, routineList, runList, longRunningRuns, stepList, approvalList, connectionList, sandboxList, eventList, usage, teamList, memoryList, triggerList, beats, channelList, deliveryList, evalTaskList, evalResultList, evalTotals, suiteList, researchProjectList, researchSourceList, researchFindingList, runStats, pendingStats, routineStats, totalsRows, goalList, watchList, attentionList, credentialList, skillList, versionCounts, jobList, queueCounts, queueBeats, slackConnections, digestList, suiteRunHistory, inboxList] = await Promise.all([
    db.select().from(agents).where(and(eq(agents.workspaceId, workspaceId), isNull(agents.deletedAt))).orderBy(agents.createdAt),
    db.select().from(messages).where(eq(messages.workspaceId, workspaceId)).orderBy(desc(messages.createdAt), desc(messages.id)).limit(MESSAGE_WINDOW + 1),
    db.select().from(routines).where(eq(routines.workspaceId, workspaceId)).orderBy(desc(routines.createdAt)),
    db.select({ ...getTableColumns(runs), longRunning: longRunningPredicate.as("long_running"), queueOwnership: observedRunOwner().as("queue_ownership") }).from(runs).where(eq(runs.workspaceId, workspaceId)).orderBy(desc(runs.startedAt)).limit(RUN_WINDOW),
    countLongRunningRuns(db, workspaceId, approvalNow),
    db.select().from(runSteps).where(eq(runSteps.workspaceId, workspaceId)).orderBy(desc(runSteps.createdAt)).limit(STEP_WINDOW),
    db.select().from(approvals).where(eq(approvals.workspaceId, workspaceId))
      .orderBy(desc(sql`case when ${pendingApprovalFilter} then 1 else 0 end`), desc(approvals.createdAt), desc(approvals.id)).limit(APPROVAL_WINDOW),
    db.select().from(connections).where(eq(connections.workspaceId, workspaceId)),
    db.select().from(sandboxes).where(eq(sandboxes.workspaceId, workspaceId)),
    db.select().from(events).where(eq(events.workspaceId, workspaceId)).orderBy(desc(events.createdAt)).limit(30),
    usageToday(workspaceId),
    db.select().from(teams).where(eq(teams.workspaceId, workspaceId)).orderBy(teams.createdAt),
    db.select().from(memories).where(eq(memories.workspaceId, workspaceId)).orderBy(desc(memories.createdAt)),
    db.select().from(triggers).where(eq(triggers.workspaceId, workspaceId)).orderBy(desc(triggers.createdAt)),
    db.select().from(schedulerHeartbeats),
    boardChannelRows(db, workspaceId, revealInboundCredentials),
    db.select().from(channelDeliveries).where(eq(channelDeliveries.workspaceId, workspaceId)).orderBy(desc(channelDeliveries.createdAt)).limit(40),
    db.select().from(evalTasks).where(eq(evalTasks.workspaceId, workspaceId)).orderBy(desc(evalTasks.createdAt)),
    db.select().from(evalResults).where(eq(evalResults.workspaceId, workspaceId)).orderBy(desc(evalResults.createdAt)).limit(100),
    // The pass rate is the whole workspace's record, not whatever fits in the 100-row window the
    // board shows. The registry already refuses windowed counts; evals use the same rule.
    db.select({
      attempts: sql<number>`count(*)::int`,
      passed: sql<number>`(count(*) filter (where ${evalResults.status} = 'PASS'))::int`,
      failed: sql<number>`(count(*) filter (where ${evalResults.status} = 'FAIL'))::int`,
      skipped: sql<number>`(count(*) filter (where ${evalResults.status} = 'SKIPPED'))::int`,
      errored: sql<number>`(count(*) filter (where ${evalResults.status} = 'ERROR'))::int`,
      medianMs: sql<number | null>`(percentile_cont(0.5) within group (order by ${evalResults.durationMs}) filter (where ${evalResults.status} in ('PASS', 'FAIL')))`,
    }).from(evalResults).where(eq(evalResults.workspaceId, workspaceId)),
    db.select().from(evalSuites).where(eq(evalSuites.workspaceId, workspaceId)).orderBy(desc(evalSuites.createdAt)),
    db.select().from(researchProjects).where(eq(researchProjects.workspaceId, workspaceId)).orderBy(desc(researchProjects.createdAt)),
    db.select().from(researchSources).where(eq(researchSources.workspaceId, workspaceId)).orderBy(desc(researchSources.pinned), desc(researchSources.createdAt)).limit(500),
    db.select().from(researchFindings).where(eq(researchFindings.workspaceId, workspaceId)).orderBy(desc(researchFindings.createdAt)).limit(500),
    db.select({
      agentId: runs.agentId,
      count: sql<number>`count(*)::int`,
      lastAt: sql<Date | null>`max(${runs.startedAt})`,
      lastStatus: sql<string | null>`(array_agg(${runs.status} order by ${runs.startedAt} desc))[1]`,
    }).from(runs).where(eq(runs.workspaceId, workspaceId)).groupBy(runs.agentId),
    db.select({ agentId: approvals.agentId, count: sql<number>`count(*)::int` }).from(approvals)
      .where(pendingApprovalFilter).groupBy(approvals.agentId),
    db.select({ agentId: routines.agentId, count: sql<number>`count(*)::int` }).from(routines)
      .where(and(eq(routines.workspaceId, workspaceId), eq(routines.enabled, true))).groupBy(routines.agentId),
    db.select({
      n: sql<number>`(select count(*)::int from runs where workspace_id = ${workspaceId} and status = 'COMPLETED' and summary not like 'Sample run:%')`,
      today: sql<number>`(select count(*)::int from messages where workspace_id = ${workspaceId} and role = 'user' and created_at >= date_trunc('day', now() at time zone 'utc'))`,
      pending: sql<number>`(select count(*)::int from ${approvals} where ${pendingApprovalFilter})`,
      nextApprovalExpiryMs: sql<number | null>`(select (extract(epoch from min(${approvals.expiresAt})) * 1000)::float8 from ${approvals} where ${pendingApprovalFilter})`,
    }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1),
    db.select().from(goals).where(eq(goals.workspaceId, workspaceId)).orderBy(desc(goals.createdAt)),
    db.select().from(watches).where(eq(watches.workspaceId, workspaceId)).orderBy(desc(watches.createdAt)),
    db.select().from(attentionItems).where(eq(attentionItems.workspaceId, workspaceId)).orderBy(desc(attentionItems.createdAt)).limit(100),
    db.select().from(credentials).where(eq(credentials.workspaceId, workspaceId)).orderBy(desc(credentials.createdAt)),
    db.select().from(skills).where(eq(skills.workspaceId, workspaceId)).orderBy(desc(skills.createdAt)),
    db.select({ skillId: skillVersions.skillId, count: sql<number>`count(*)::int` }).from(skillVersions)
      .where(sql`${skillVersions.skillId} in (select id from skills where workspace_id = ${workspaceId})`).groupBy(skillVersions.skillId),
    db.select({ ...getTableColumns(jobs), stalled: stalledJobPredicate.as("stalled") }).from(jobs).where(eq(jobs.workspaceId, workspaceId)).orderBy(desc(jobs.createdAt)).limit(30),
    db.select(queueStatusCounts).from(jobs).where(eq(jobs.workspaceId, workspaceId)),
    db.select().from(workerHeartbeats).orderBy(desc(workerHeartbeats.lastSeenAt)).limit(1),
    db.select({ id: channelConnections.id, kind: channelConnections.kind, name: channelConnections.name, externalId: channelConnections.externalId, allowedSenders: channelConnections.allowedSenders, teamId: channelConnections.teamId, enabled: channelConnections.enabled, lastEventAt: channelConnections.lastEventAt, createdAt: channelConnections.createdAt }).from(channelConnections).where(eq(channelConnections.workspaceId, workspaceId)).orderBy(desc(channelConnections.createdAt)),
    db.select().from(digests).where(eq(digests.workspaceId, workspaceId)).orderBy(desc(digests.createdAt)),
    db.select().from(suiteRuns).where(eq(suiteRuns.workspaceId, workspaceId)).orderBy(desc(suiteRuns.startedAt)).limit(120),
    boardInboxRows(db, workspaceId, revealInboundCredentials),
  ]);
  const olderMessages = messagePage.length > MESSAGE_WINDOW;
  const messageList = (olderMessages ? messagePage.slice(0, MESSAGE_WINDOW) : messagePage).reverse();
  const completedRunsCount = totalsRows[0]?.n ?? 0;
  const messagesTodayCount = totalsRows[0]?.today ?? 0;
  const pendingApprovalsCount = totalsRows[0]?.pending ?? 0;
  // The registry's counts are exact aggregates, not the 60-row board window.
  const registryStats = new Map<string, RegistryStats>();
  const statFor = (agentId: string) => registryStats.get(agentId) ?? { lastRunAt: null, lastRunStatus: null, runCount: 0, pendingApprovals: 0, routineCount: 0 };
  for (const row of runStats) registryStats.set(row.agentId, { ...statFor(row.agentId), lastRunAt: row.lastAt, lastRunStatus: row.lastStatus, runCount: Number(row.count) });
  for (const row of pendingStats) registryStats.set(row.agentId, { ...statFor(row.agentId), pendingApprovals: Number(row.count) });
  for (const row of routineStats) registryStats.set(row.agentId, { ...statFor(row.agentId), routineCount: Number(row.count) });
  // A consult card must still show the peer's answer the day after it happened. The day window is
  // there to keep the index's "today" list small — it was never meant to erase stored evidence.
  const startOfUtcDay = new Date(new Date().toISOString().slice(0, 10));
  const consultedMessageIds = messageList.filter(m => Array.isArray((m.metadata as Record<string, unknown> | null)?.consulted)).map(m => m.id);
  const delegationList = await db.select().from(delegations)
    .where(and(eq(delegations.workspaceId, workspaceId), or(gte(delegations.createdAt, startOfUtcDay), consultedMessageIds.length ? inArray(delegations.messageId, consultedMessageIds) : sql`false`)))
    .orderBy(desc(delegations.createdAt)).limit(80);
  return {
    workspace,
    olderMessages,
    overview: {
      activeAgents: agentList.filter(a => a.status === "ACTIVE").length,
      enabledRoutines: routineList.filter(r => r.enabled).length,
      completedRuns: completedRunsCount,
      pendingApprovals: pendingApprovalsCount,
      approvalCheckedAtMs: approvalNow.getTime(),
      nextApprovalExpiryMs: totalsRows[0]?.nextApprovalExpiryMs ?? null,
      messagesToday: messagesTodayCount,
    },
    agents: agentList.map(a => ({ ...a, capabilities: normaliseCapabilities(a.capabilities) })), messages: messageList, routines: routineList, runs: runList, steps: stepList, approvals: approvalList.map(a => ({ ...a, status: effectiveApprovalStatus(a, approvalNow) })), connections: connectionList, sandboxes: sandboxList, events: eventList, memories: memoryList,
    // `token` is a digest (spec 40): the payload exposes the preview a human can recognise and
    // never the value a webhook replays.
    triggers: triggerList.map(t => ({ ...t, tokenPreview: t.tokenPreview || null, token: undefined })),
    // The target is a credential, so the browser gets its host and never its path or query.
    channels: channelList.map(c => ({
      id: c.id, teamId: c.teamId, name: c.name, kind: c.kind, targetHost: redactTarget(c.target), token: inboundTokenForBoard(c.token, revealInboundCredentials),
      enabled: c.enabled, lastDeliveryAt: c.lastDeliveryAt?.toISOString() ?? null, lastStatus: c.lastStatus,
      lastError: c.lastError, delivered: c.delivered, failed: c.failed, lastInboundAt: c.lastInboundAt?.toISOString() ?? null,
      createdAt: c.createdAt.toISOString(),
    })),
    channelDeliveries: deliveryList.map(d => ({
      id: d.id, channelId: d.channelId, direction: d.direction, event: d.event, status: d.status,
      detail: d.detail, runId: d.runId, createdAt: d.createdAt.toISOString(),
    })),
    evals: {
      tasks: evalTaskList.map(t => ({ id: t.id, agentId: t.agentId, name: t.name, prompt: t.prompt, expected: t.expected, createdAt: t.createdAt.toISOString() })),
      results: evalResultList.map(r => ({ id: r.id, taskId: r.taskId, agentId: r.agentId, runId: r.runId, status: r.status, score: r.score, detail: r.detail, durationMs: r.durationMs, createdAt: r.createdAt.toISOString() })),
      suites: suiteList.map(s => ({
        id: s.id, agentId: s.agentId, name: s.name, taskIds: s.taskIds, callCeiling: s.callCeiling, status: s.status,
        passed: s.passed, failed: s.failed, skipped: s.skipped, errored: s.errored, modelCalls: s.modelCalls,
        passRate: suitePassRate(s), startedAt: s.startedAt?.toISOString() ?? null, finishedAt: s.finishedAt?.toISOString() ?? null, createdAt: s.createdAt.toISOString(),
      })),
      summary: summariseEvalTotals(evalTotals[0]),
    },
    research: {
      projects: researchProjectList.map(p => ({
        id: p.id, name: p.name, question: p.question, status: p.status, agentId: p.agentId, teamId: p.teamId,
        createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString(),
        sourceCount: researchSourceList.filter(s => s.projectId === p.id).length,
        findingCount: researchFindingList.filter(f => f.projectId === p.id).length,
      })),
      sources: researchSourceList.map(s => ({
        id: s.id, projectId: s.projectId, url: s.url, host: s.host, title: s.title, excerpt: s.excerpt,
        note: s.note, tag: s.tag, pinned: s.pinned, addedBy: s.addedBy,
        fetchedAt: s.fetchedAt?.toISOString() ?? null, createdAt: s.createdAt.toISOString(),
      })),
      findings: researchFindingList.map(f => ({ id: f.id, projectId: f.projectId, text: f.text, sourceIds: f.sourceIds, createdAt: f.createdAt.toISOString() })),
    },
    registry: buildRegistry(agentList, teamList, registryStats),
    scheduler: (() => {
      const now = new Date();
      const interval = schedulerIntervalSeconds();
      const enabled = workerEnabled();
      const cronConfigured = Boolean(process.env.CRON_SECRET);
      const w = beats.find(b => b.source === "worker") ?? null;
      const c = beats.find(b => b.source === "cron") ?? null;
      const worker = driverState(w, interval, now, enabled);
      const cron = cronState(c, cronConfigured, now);
      return { headline: alwaysOn(worker, cron), now: now.toISOString(), intervalSeconds: interval, worker: { enabled, state: worker, beat: w }, cron: { configured: cronConfigured, state: cron, beat: c } };
    })(),
    sandboxProvider: sandboxProvider.name,
    sandbox: { provider: sandboxProvider.name, capabilities: sandboxProvider.capabilities },
    toolNotes: {
      browser: unavailableReason("browser", { sandboxActive: sandboxProvider.name !== "unconfigured" }),
      run_command: unavailableReason("run_command", { sandboxActive: sandboxProvider.name !== "unconfigured" }),
    },
    profiles: publicProfiles(profiles),
    providers: Object.fromEntries(profiles.map(p => [p.name, p.configured])) as Record<string, boolean>,
    modelConfigured: profiles.some(p => p.configured),
    modelSelections: modelSelections(),
    teams: teamList,
    delegations: delegationList,
    // Spec 36 — goals, the watches that observe for them, and the deduplicated inbox in between.
    // Evidence rides with every item, so the inbox is a record, not a notification.
    goals: goalList.map(g => ({ ...g, createdAt: g.createdAt.toISOString(), lastCheckedAt: g.lastCheckedAt?.toISOString() ?? null, nextCheckAt: g.nextCheckAt?.toISOString() ?? null })),
    watches: watchList.map(w => ({ ...w, createdAt: w.createdAt.toISOString(), lastCheckedAt: w.lastCheckedAt?.toISOString() ?? null, nextCheckAt: w.nextCheckAt?.toISOString() ?? null })),
    attention: attentionList.map(a => ({ ...a, createdAt: a.createdAt.toISOString(), lastSeenAt: a.lastSeenAt.toISOString(), resolvedAt: a.resolvedAt?.toISOString() ?? null })),
    // The vault's rows are names only: an envelope never leaves the server, and the count of
    // credentials is not a list of what they open.
    credentials: credentialList.map(c => ({ id: c.id, label: c.label, kind: c.kind, createdBy: c.createdBy, lastUsedAt: c.lastUsedAt?.toISOString() ?? null, createdAt: c.createdAt.toISOString() })),
    skills: skillList.map(s => ({ ...s, versions: Number(versionCounts.find(v => v.skillId === s.id)?.count ?? 0), createdAt: s.createdAt.toISOString(), updatedAt: s.updatedAt.toISOString() })),
    // Spec 30 — the durable queue as the browser sees it: the newest jobs, and whether a worker
    // is actually alive right now (same staleness window the tick's fallback decision uses).
    jobs: jobList.map(j => ({ id: j.id, kind: j.kind, subjectId: j.subjectId, status: j.status, stalled: j.stalled, attempts: j.attempts, maxAttempts: j.maxAttempts, runAt: j.runAt.toISOString(), lastError: j.lastError, idempotencyKey: j.idempotencyKey, createdAt: j.createdAt.toISOString(), updatedAt: j.updatedAt.toISOString() })),
    queue: (() => {
      const beat = queueBeats[0] ?? null;
      const stale = workerIsStale(beat?.lastSeenAt ?? null, new Date());
      return {
        workerLive: !stale,
        lastSeenAt: beat?.lastSeenAt?.toISOString() ?? null,
        pid: beat?.pid ?? null,
        staleWindowMs: WORKER_STALE_MS,
        paused: Boolean(workspace.pausedAt),
        pending: Number(queueCounts[0]?.pending ?? 0),
        stalled: Number(queueCounts[0]?.stalled ?? 0),
        longRunningRuns,
      };
    })(),
    // Spec 35 — native Slack app connections: names and status only, never the sealed envelope.
    slackConnections: slackConnections.map(c => ({ id: c.id, kind: c.kind, name: c.name, externalId: c.externalId, allowedSenders: c.allowedSenders, teamId: c.teamId, enabled: c.enabled, lastEventAt: c.lastEventAt?.toISOString() ?? null, createdAt: c.createdAt.toISOString() })),
    digest: digestList.map(d => ({ id: d.id, cadence: d.cadence, channelId: d.channelId, enabled: d.enabled, lastSentAt: d.lastSentAt?.toISOString() ?? null, nextSendAt: d.nextSendAt?.toISOString() ?? null })),
    // Spec 45 — the reliability ops loop: every suite run is a point; the trend and the revision
    // rate are read from this sequence, not from the suite's latest-counts row.
    // Inbound tokens are bearer credentials; only an authorized writer can receive a usable URL.
    // Viewer payloads retain inbox status and configuration without its credential.
    inboxes: inboxList.map(i => ({ id: i.id, agentId: i.agentId, slug: i.slug, token: inboundTokenForBoard(i.token, revealInboundCredentials), enabled: i.enabled, allowedSenders: i.allowedSenders, lastInboundAt: i.lastInboundAt?.toISOString() ?? null, createdAt: i.createdAt.toISOString() })),
    suiteRuns: suiteRunHistory.map(h => ({ id: h.id, suiteId: h.suiteId, status: h.status, passed: h.passed, failed: h.failed, skipped: h.skipped, errored: h.errored, modelCalls: h.modelCalls, trigger: h.trigger, benchmarkCaseId:h.benchmarkCaseId, benchmarkContextId:h.benchmarkContextId, expectedTaskCount: h.expectedTaskCount, availableTaskCount: h.availableTaskCount, gateThreshold: h.gateThreshold, gateRequireComplete: h.gateRequireComplete, gateVerdict: h.gateVerdict, startedAt: h.startedAt.toISOString(), finishedAt: h.finishedAt?.toISOString() ?? null })),
    toolPolicy: { allowedHosts: parseAllowlist(process.env.TOOL_ALLOWED_HOSTS).length, credentialKeyConfigured: Boolean(process.env.CREDENTIAL_ENCRYPTION_KEY) },
    // Spec 46 — the usage rows priced where the env declares a price; unpriced providers carry
    // null, and the UI says so instead of implying free work.
    limits: (() => {
      const prices = parsePricing(process.env);
      return {
        dailyModelCalls: dailyCallLimit(),
        usage: usage.map(u => ({ ...u, costUsd: costUsd(prices, u.provider, u.inputTokens, u.outputTokens) })),
        todayCostUsd: usage.reduce((sum, u) => sum + (costUsd(prices, u.provider, u.inputTokens, u.outputTokens) ?? 0), 0),
        pricingConfigured: usage.every(u => costUsd(prices, u.provider, u.inputTokens, u.outputTokens) !== null),
        maxDelegations: maxDelegations(),
      };
    })(),
    // Names only: what the sign-in screen would build itself from, and what a half-configured
    // provider is missing. A secret never appears here — this whole payload goes to the browser.
    auth: (() => { const d = loadAuthProviders(process.env); return { providers: d.providers.map(p => ({ name: p.name, label: p.label })), incomplete: d.incomplete, requireSignin }; })(),
    // Who the request is, and — for the owner — who else is in. The people list carries no tokens,
    // no issuers' raw subjects beyond an opaque id, and reaches only the member whose role is owner.
    identity: await (async () => {
      // A late stream must not combine the old tenant board with identity/role from a changed session.
      if (!actor || actor.workspaceId !== workspaceId) return { signedIn: null, people: [], workspaces: [] };
      const memberWorkspaces = requireSignin ? await listAuthenticatedWorkspaces(db, actor) : [];
      const people = actor.role === "owner" ? (await listPeople(workspaceId)).map(p => ({ id: p.id, name: p.name, email: p.email, role: p.role, addedAt: p.addedAt.toISOString(), lastSeenAt: p.lastSeenAt?.toISOString() ?? null, sessions: p.sessions })) : [];
      return { signedIn: { name: actor.name, email: actor.email, role: actor.role }, people, workspaces: memberWorkspaces };
    })(),
  };
}
