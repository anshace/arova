/** Purpose-built export projections. Do not scrub user text or modify operational records. */
const OMITTED = "[diagnostic omitted from export]";
export const diagnosticMarker = (value: unknown) => value === null || value === undefined || value === "" ? null : OMITTED;

export function portableDeliveryEvent<T extends { type: string; detail: string }>(row: T) {
  if (row.type !== "digest.sent") return row;
  // Legacy workers encoded both successful and failed delivery in a digest.sent event.
  // Only classify the two writer prefixes; never infer a success from the event type alone.
  const detail = row.detail.startsWith("delivered to ") ? "Digest delivered; target omitted."
    : row.detail.startsWith("delivery to ") && row.detail.includes(" failed: ") ? "Digest delivery failed; diagnostic omitted."
    : "Digest delivery outcome unavailable; detail omitted.";
  return { ...row, detail };
}

export function portableWatchAttention<T extends Record<string, unknown>>(row: T) {
  const e = row.evidence;
  if (row.kind !== "system" || !e || typeof e !== "object" || Array.isArray(e)) return row;
  const evidence = e as Record<string, unknown>;
  if (typeof evidence.watchId !== "string" || !Object.hasOwn(evidence, "error")) return row;
  // The worker duplicates the provider failure into the body as well as evidence.error.
  return { ...row, body: "Watch check failed; diagnostic omitted.", evidence: {
    watchId: evidence.watchId, ...(typeof evidence.jobId === "string" ? { jobId: evidence.jobId } : {}), error: OMITTED,
  } };
}
