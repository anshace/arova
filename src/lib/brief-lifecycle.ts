import { and, eq } from "drizzle-orm";
import type { db } from "../db/index.ts";
import { messages, runs, runSteps } from "../db/schema.ts";

export type BriefRunState = { status: string; summary: string };

/** Read only the exact run in this workspace; any missing or non-RUNNING row stops dispatch. */
export async function readBriefRunState(database: Pick<typeof db, "select">, workspaceId: string, runId: string): Promise<BriefRunState | null> {
  const [row] = await database.select({ status: runs.status, summary: runs.summary }).from(runs)
    .where(and(eq(runs.workspaceId, workspaceId), eq(runs.id, runId))).limit(1);
  return row ?? null;
}

type BriefReportCommit = {
  workspaceId: string; runId: string; teamId: string; briefId: string;
  author: { id: string; name: string };
  reply: { content: string; kind: string; metadata: Record<string, unknown> };
  summary: string; stepDetail: string;
};

/**
 * The lead's successful synthesis and terminal run evidence share a transaction. A cancellation
 * that already owns RUNNING prevents any successful post; a late insert failure rolls back the
 * terminal transition. No model call, notification, or other external effect runs here.
 */
export async function commitBriefReport(database: Pick<typeof db, "transaction">, input: BriefReportCommit): Promise<typeof messages.$inferSelect | null> {
  return database.transaction(async tx => {
    const [finished] = await tx.update(runs).set({ status: "COMPLETED", summary: input.summary, completedAt: new Date() })
      .where(and(eq(runs.workspaceId, input.workspaceId), eq(runs.id, input.runId), eq(runs.status, "RUNNING")))
      .returning({ id: runs.id });
    if (!finished) return null;
    const [post] = await tx.insert(messages).values({
      workspaceId: input.workspaceId, teamId: input.teamId, role: "assistant",
      content: input.reply.content, kind: input.reply.kind,
      metadata: { ...input.reply.metadata, briefId: input.briefId, runId: input.runId, authoredBy: input.author.id, authoredByName: input.author.name },
    }).returning();
    if (!post) throw new Error("The brief report could not be stored.");
    await tx.insert(runSteps).values({ workspaceId: input.workspaceId, runId: input.runId, title: "Report posted", detail: input.stepDetail });
    return post;
  });
}
