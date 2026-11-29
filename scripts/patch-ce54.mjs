import { readFileSync, writeFileSync } from "node:fs";

// ── schema: suite cadences ──
let s = readFileSync("src/db/schema.ts", "utf8");
s = s.replace(
  `  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: created(),
}, t => [uniqueIndex("eval_suites_workspace_name_unique").on(t.workspaceId, t.name), index("eval_suites_workspace_index").on(t.workspaceId, t.createdAt)]);`,
  `  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  /** Spec 54 — a cadence turns the suite into continuous evals: the tick enqueues it as a durable
   * job (spec 45's stage 3), the worker runs it through the same runner, and the history says so. */
  cadence: text("cadence"), nextRunAt: timestamp("next_run_at", { withTimezone: true }),
  createdAt: created(),
}, t => [uniqueIndex("eval_suites_workspace_name_unique").on(t.workspaceId, t.name), index("eval_suites_workspace_index").on(t.workspaceId, t.createdAt), index("eval_suites_due_index").on(t.cadence, t.nextRunAt)]);`
);
writeFileSync("src/db/schema.ts", s);
console.log("suite cadence columns added");

// ── jobs: eval_suite kind ──
let j = readFileSync("src/lib/jobs.ts", "utf8");
j = j.replace(
  'export type JobKind = "routine" | "manual_run" | "trigger_brief" | "watch_check" | "digest" | "channel_retry";',
  'export type JobKind = "routine" | "manual_run" | "trigger_brief" | "watch_check" | "digest" | "channel_retry" | "eval_suite";'
);
writeFileSync("src/lib/jobs.ts", j);
console.log("eval_suite job kind");

// ── routine-runner: due suites enqueue ──
let r = readFileSync("src/lib/routine-runner.ts", "utf8");
r = r.replace(
  'import { digests, messages, routines, runs, runSteps, schedulerHeartbeats, watches, workspaces } from "@/db/schema";',
  'import { digests, evalSuites, messages, routines, runs, runSteps, schedulerHeartbeats, watches, workspaces } from "@/db/schema";'
);
const digestTail = `    const enqueued = await enqueueJob({ workspaceId, kind: "digest", subjectId: digest.id, payload: { digestId: digest.id }, idempotencyKey: occurrenceKey("digest", digest.id, dueAt ?? now), createdBy: "tick" });
    if (!enqueued.deduplicated) started.push(Promise.resolve(enqueued.id));
  }
  return started;
}`;
if (!r.includes(digestTail)) { console.log("DIGEST TAIL NOT FOUND"); process.exit(1); }
r = r.replace(digestTail, `    const enqueued = await enqueueJob({ workspaceId, kind: "digest", subjectId: digest.id, payload: { digestId: digest.id }, idempotencyKey: occurrenceKey("digest", digest.id, dueAt ?? now), createdBy: "tick" });
    if (!enqueued.deduplicated) started.push(Promise.resolve(enqueued.id));
  }
  // Spec 54 — due suites enqueue as durable eval jobs: continuous evals ride the same queue, the
  // same claim and the same honest SKIP the board and the CI gate use.
  const dueSuites = await db.select().from(evalSuites)
    .where(and(eq(evalSuites.workspaceId, workspaceId), sql\`\${evalSuites.cadence} IS NOT NULL\`, lte(evalSuites.nextRunAt, now), sql\`\${evalSuites.nextRunAt} IS NOT NULL\`))
    .orderBy(evalSuites.nextRunAt).limit(5);
  for (const suite of dueSuites) {
    const dueAt = suite.nextRunAt;
    const next = nextRunAt(suite.cadence!, ws?.timezone || "UTC", now);
    const [claimedSuite] = await db.update(evalSuites)
      .set({ nextRunAt: next })
      .where(and(eq(evalSuites.id, suite.id), lte(evalSuites.nextRunAt, now)))
      .returning();
    if (!claimedSuite) continue;
    const enqueued = await enqueueJob({ workspaceId, kind: "eval_suite", subjectId: suite.id, payload: { suiteId: suite.id }, idempotencyKey: occurrenceKey("eval_suite", suite.id, dueAt ?? now), createdBy: "tick" });
    if (!enqueued.deduplicated) started.push(Promise.resolve(enqueued.id));
  }
  return started;
}`);
writeFileSync("src/lib/routine-runner.ts", r);
console.log("suite enqueue added");

// ── worker: eval_suite execution ──
let w = readFileSync("src/worker/index.ts", "utf8");
w = w.replace(
  'import { agents, attentionItems, channelConnections, channels, credentials, digests, events, goals, jobs, modelUsage, routines, teams, triggers, watches, workerHeartbeats, workspaces as workspacesTable } from "@/db/schema";',
  'import { agents, attentionItems, channelConnections, channels, credentials, digests, evalSuites, evalTasks, events, goals, jobs, modelUsage, routines, suiteRuns, teams, triggers, watches, workerHeartbeats, workspaces as workspacesTable } from "@/db/schema";'
);
w = w.replace(
  'import { resolveLead } from "@/lib/channel";',
  'import { resolveLead } from "@/lib/channel";\nimport { runSuiteTasks } from "@/lib/suite";\nimport { executeEvalTask } from "@/lib/eval-runner";\nimport { normaliseCapabilities, tokenBudgetFor } from "@/lib/tools";\nimport { splitReasoning } from "@/lib/markdown";\nimport { requestTimeoutMsHolder } from "@/lib/worker-config-shim";'
);
const evalAnchor = `    } else if (job.kind === "channel_retry") {`;
if (!w.includes(evalAnchor)) { console.log("EVAL ANCHOR NOT FOUND"); process.exit(1); }
w = w.replace(evalAnchor, `    } else if (job.kind === "eval_suite") {
      // Spec 54 — continuous evals: the queued suite runs through the same runner the board and
      // the CI gate use. Without a model key the run SKIPS honestly into the history, so the
      // trend shows the gap instead of hiding it.
      const payload = job.payload as { suiteId?: string };
      const suiteRef = payload.suiteId ?? job.subjectId;
      if (!suiteRef) throw new Error("The job names no suite.");
      const [suite] = await db.select().from(evalSuites).where(eq(evalSuites.id, suiteRef)).limit(1);
      if (!suite) { await finalize(job, { status: "COMPLETED" }); return; }
      const [agent] = await db.select().from(agents).where(eq(agents.id, suite.agentId)).limit(1);
      const tasks = (await db.select().from(evalTasks).where(and(eq(evalTasks.workspaceId, suite.workspaceId), eq(evalTasks.agentId, suite.agentId))))
        .filter(t => suite.taskIds.includes(t.id))
        .sort((a, b) => suite.taskIds.indexOf(a.id) - suite.taskIds.indexOf(b.id));
      const startedAt = new Date();
      let counts = { passed: 0, failed: 0, skipped: 0, errored: 0, modelCalls: 0 };
      let status = "COMPLETE";
      const profile = agent ? resolveForAgent(agent.provider, loadProfiles()) : null;
      if (!agent || !profile || !profile.configured || profile.name === "local" || !tasks.length) {
        status = "SKIPPED";
        counts = { ...counts, skipped: tasks.length };
      } else {
        const system = await systemPromptFor(job.workspaceId, agent, []);
        const outcome = await runSuiteTasks(tasks, suite.callCeiling, task => executeEvalTask({ workspaceId: job.workspaceId, task, agent, profile, system }).then(a => a.outcome));
        counts = outcome.counts;
        status = outcome.status;
      }
      const finalStatus = await finalize(job, { status: "COMPLETED" });
      await db.insert(suiteRuns).values({ workspaceId: suite.workspaceId, suiteId: suite.id, status, ...counts, trigger: "queue", startedAt, finishedAt: new Date() });
      await db.update(evalSuites).set({ ...counts, status, startedAt, finishedAt: new Date() }).where(eq(evalSuites.id, suite.id));
      await db.insert(events).values({ workspaceId: suite.workspaceId, agentId: suite.agentId, type: "suite.scheduled_run", detail: \`\${suite.name}: \${status} (\${counts.passed}/\${counts.passed + counts.failed} scored)\` });
    } else if (job.kind === "channel_retry") {`
);
writeFileSync("src/worker/index.ts", w);
console.log("worker eval_suite added");
