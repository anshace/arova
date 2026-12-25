import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { runs } from "@/db/schema";
import type { RunStore } from "@/lib/run-contract";

/** The production store for the run contract: guarded terminal run writes only. */
export const drizzleRunStore: RunStore = {
  async finishIfRunning(runId, status, summary, completedAt) {
    const [row] = await db.update(runs).set({ status, summary, completedAt })
      .where(and(eq(runs.id, runId), eq(runs.status, "RUNNING")))
      .returning({ id: runs.id });
    return Boolean(row);
  },
};
