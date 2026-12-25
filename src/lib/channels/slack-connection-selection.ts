import { verifySlackSignature } from "./slack.ts";

export const SLACK_CONNECTION_CANDIDATE_LIMIT = 16;
type Headers = Parameters<typeof verifySlackSignature>[1];
type SignedBody = Parameters<typeof verifySlackSignature>[2];

/**
 * Provider workspace IDs are not credentials and may repeat in the configured connection
 * list. Authentication chooses one enabled connection by its own verified signature, never
 * by row ordering or sender allow-list. An overflow or multiple valid matches is ambiguous:
 * no selection. Read only the bounded candidates and never expose their signing secrets.
 */
export function selectVerifiedSlackConnection<T extends { enabled: boolean }>(
  candidates: readonly T[], headers: Headers, body: SignedBody, nowMs: number,
  readSigningSecret: (candidate: T) => string | null,
): T | null {
  if (!candidates.length || candidates.length > SLACK_CONNECTION_CANDIDATE_LIMIT) return null;
  let selected: T | null = null;
  let verified = 0;
  for (const candidate of candidates) {
    if (!candidate.enabled) continue;
    try {
      const secret = readSigningSecret(candidate);
      if (typeof secret === "string" && secret && verifySlackSignature(secret, headers, body, nowMs)) {
        selected = candidate;
        verified++;
      }
    } catch {
      // An unreadable/malformed envelope cannot authenticate a request. Do not log its
      // contents or let it prevent verification of the other bounded enabled candidates.
    }
  }
  return verified === 1 ? selected : null;
}
