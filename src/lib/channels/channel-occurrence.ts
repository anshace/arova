import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { db } from "../../db/index.ts";
import { channelDeliveries, runs } from "../../db/schema.ts";

export const CHANNEL_OCCURRENCE_PREFIX = "arova:channel:v2:";
const hash = (input: string) => createHash("sha256").update(input).digest("hex");

/** Caller keys are opaque values, not run identifiers. No credential appears in a new persisted key. */
export function channelOccurrenceKeys(workspace: string, channel: string, token: string, text: string, supplied: string | null) {
  const scoped = CHANNEL_OCCURRENCE_PREFIX + hash(JSON.stringify([workspace, channel, supplied === null ? "text" : "key", supplied ?? text]));
  const legacy = (supplied ?? "channel:" + hash(token + "\n" + text)).slice(0, 200);
  return { scoped, legacy };
}

type Receipt = { runId: string; status: string; summary: string };
export async function channelReceipt(database: Pick<typeof db, "select">, workspace: string, channel: string, keys: { scoped: string; legacy: string }): Promise<{ kind: "new" | "unconfirmed" } | { kind: "recorded"; receipt: Receipt }> {
  // Look for any possible historical occurrence before starting work, without reading its outcome.
  const candidates = await database.select({ id: runs.id, key: runs.idempotencyKey }).from(runs)
    .where(and(eq(runs.workspaceId, workspace), inArray(runs.idempotencyKey, [keys.scoped, keys.legacy]))).limit(2);
  const current = candidates.find(r => r.key === keys.scoped);
  const candidate = current ?? candidates.find(r => r.key === keys.legacy);
  if (!candidate) return { kind: "new" };
  // The final inbound receipt is available only after the brief and its delivery write. No
  // receipt means unresolved, not permission to return an arbitrary run or start a new one.
  const records = await database.select({ status: channelDeliveries.status, summary: channelDeliveries.detail }).from(channelDeliveries)
    .where(and(eq(channelDeliveries.workspaceId, workspace), eq(channelDeliveries.channelId, channel), eq(channelDeliveries.runId, candidate.id),
      eq(channelDeliveries.event, current ? "inbound.v2" : "inbound"), eq(channelDeliveries.direction, "in"))).limit(2);
  if (records.length !== 1) return { kind: "unconfirmed" };
  // Use only the channel's recorded response, never a possibly unrelated run summary.
  return { kind: "recorded", receipt: { runId: candidate.id, ...records[0] } };
}
