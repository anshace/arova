/** All model work and per-task attempts finish before this transaction. Never replay after an unclear commit. */
import { and, eq, isNull, lt, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { agents, evalSuites, events, suiteRuns } from "../db/schema.ts";
import { buildSuiteRunHistoryValues } from "./suite-history.ts";
import { suitePassRate, type SuiteCounts, type SuiteStatus } from "./suite.ts";

type ManualRun = {
  benchmarkCaseId?: string | null; benchmarkContextId?: string | null;
  workspaceId: string; suiteId: string; agentId: string; status: SuiteStatus; counts: SuiteCounts;
  expectedTaskCount: number; availableTaskCount: number; startedAt: Date; finishedAt: Date; callCeiling: number;
};

export async function persistManualSuiteEvidence(database: Pick<NodePgDatabase, "transaction">, run: ManualRun) {
  // This fixed message deliberately does not distinguish rollback from lost commit acknowledgement.
  // Previously completed individual attempts remain valid either way.
  try {
    const history = buildSuiteRunHistoryValues({ ...run, trigger: "person" });
    return await database.transaction(async tx => {
      const [seat] = await tx.select({ id: agents.id }).from(agents).where(and(
        eq(agents.workspaceId, run.workspaceId), eq(agents.id, run.agentId), isNull(agents.deletedAt),
      )).limit(1).for("share");
      if (!seat) return null;
      const scope = and(eq(evalSuites.workspaceId, run.workspaceId), eq(evalSuites.id, run.suiteId), eq(evalSuites.agentId, run.agentId));
      const [suite] = await tx.select({ id: evalSuites.id, name: evalSuites.name }).from(evalSuites).where(scope).limit(1).for("update");
      if (!suite) return null;
      const [stored] = await tx.insert(suiteRuns).values(history).returning({ id: suiteRuns.id });
      if (!stored) throw new Error("History unavailable");
      // Every completion gets history, but an older/equal-started one must not replace the latest.
      await tx.update(evalSuites).set({ ...run.counts, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt })
        .where(and(scope, or(isNull(evalSuites.startedAt), lt(evalSuites.startedAt, run.startedAt))));
      const [event] = await tx.insert(events).values({ workspaceId: run.workspaceId, agentId: run.agentId, type: "suite.ran",
        detail: `${suite.name}: ${run.status}, ${run.counts.modelCalls} call(s)` }).returning({ id: events.id });
      if (!event) throw new Error("Audit unavailable");
      // The caller asked for its own run, not the current latest summary after a concurrent finish.
      return { id: suite.id, name: suite.name, status: run.status, ...run.counts, passRate: suitePassRate(run.counts), callCeiling: run.callCeiling };
    });
  } catch {
    throw new Error("Manual suite completion could not be confirmed. Inspect suite history and individual attempts before running it again.");
  }
}
