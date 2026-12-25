/** Resolve persisted delivery/watch job subjects before reading credentials or calling a transport. */
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { approvals, channels, digests, runs, watches } from "../db/schema.ts";
import type { ChannelEvent } from "./channels.ts";

type Database = Pick<NodePgDatabase, "select">;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function queuedSubjectReference(subject: string | null, ref: unknown): string | null {
  if (subject !== null && !uuid.test(subject)) return null;
  if (ref != null && (typeof ref !== "string" || !uuid.test(ref))) return null;
  if (subject && typeof ref === "string" && subject.toLowerCase() !== ref.toLowerCase()) return null;
  return (typeof ref === "string" ? ref : subject)?.toLowerCase() ?? null;
}

export async function queuedChannel(database: Database, workspaceId: string, subject: string | null, ref: unknown) {
  const id = queuedSubjectReference(subject, ref);
  if (!id) return null;
  const [row] = await database.select().from(channels).where(and(eq(channels.id,id),eq(channels.workspaceId,workspaceId),eq(channels.enabled,true))).limit(1);
  return row ?? null;
}
export async function queuedDigest(database: Database, workspaceId: string, subject: string | null, ref: unknown) {
  const id = queuedSubjectReference(subject, ref);
  if (!id) return null;
  const [row] = await database.select().from(digests).where(and(eq(digests.id,id),eq(digests.workspaceId,workspaceId),eq(digests.enabled,true))).limit(1);
  return row ?? null;
}
export async function queuedWatch(database: Database, workspaceId: string, subject: string | null, ref: unknown) {
  const id = queuedSubjectReference(subject, ref);
  if (!id) return null;
  const [row] = await database.select().from(watches).where(and(eq(watches.id,id),eq(watches.workspaceId,workspaceId),eq(watches.enabled,true))).limit(1);
  return row ?? null;
}

/** Do not project a queued event until any referenced run/approval belongs to this workspace. */
export async function queuedDeliveryEvent(database: Database, workspaceId: string, value: unknown): Promise<ChannelEvent | null> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const e = value as Record<string, unknown>;
  if (e.kind !== "run" && e.kind !== "approval" && e.kind !== "test" && e.kind !== "digest") return null;
  if (typeof e.title !== "string" || typeof e.status !== "string" || typeof e.summary !== "string") return null;
  if ((e.agentName != null && typeof e.agentName !== "string") || (e.teamName != null && typeof e.teamName !== "string")) return null;
  const runId=queuedSubjectReference(null,e.runId), approvalId=queuedSubjectReference(null,e.approvalId);
  if (e.runId != null && (!runId || !(await database.select({id:runs.id}).from(runs).where(and(eq(runs.id,runId),eq(runs.workspaceId,workspaceId))).limit(1))[0])) return null;
  if (e.approvalId != null && (!approvalId || !(await database.select({id:approvals.id}).from(approvals).where(and(eq(approvals.id,approvalId),eq(approvals.workspaceId,workspaceId))).limit(1))[0])) return null;
  return {kind:e.kind,title:e.title,status:e.status,summary:e.summary,...(typeof e.agentName==="string"?{agentName:e.agentName}:{}),
    ...(typeof e.teamName==="string"?{teamName:e.teamName}:{}),...(runId?{runId}:{}),...(approvalId?{approvalId}:{})};
}
