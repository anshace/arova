import { desc, eq, getTableColumns, sql } from "drizzle-orm";
import type { db } from "../db/index.ts";
import { agentInboxes, channels } from "../db/schema.ts";

type TokenActor = { userId: string; workspaceId: string; role: string };
const writer = (role: string) => role === "owner" || role === "operator" || role === "member";

/** Inbound URLs are bearer credentials, not read-only configuration. A bound actor cannot
 * inherit a different live session's rights. A demo can see its own credentials only through
 * its existing matching workspace cookie and only when required sign-in is off. */
export function mayRevealInboundCredentials(workspaceId: string, bound: TokenActor | null, current: TokenActor | null, requireSignin: boolean, demoWorkspaceId: string | null): boolean {
  if (bound || current) {
    return !!bound && !!current && bound.userId === current.userId &&
      bound.workspaceId === workspaceId && current.workspaceId === workspaceId &&
      writer(bound.role) && writer(current.role);
  }
  return !requireSignin && !!demoWorkspaceId && demoWorkspaceId.toLowerCase() === workspaceId.toLowerCase();
}

/** Defense in depth: even if a caller supplies an unredacted row, the public token stays null. */
export function inboundTokenForBoard(token: string | null, reveal: boolean): string | null {
  return reveal ? token : null;
}

/** Select a literal null instead of reading usable tokens from the database for unauthorized
 * board readers. Preserve the ordinary configuration/status columns of the same workspace. */
export function boardChannelRows(database: Pick<typeof db, "select">, workspaceId: string, reveal: boolean) {
  return database.select({ ...getTableColumns(channels), token: reveal ? channels.token : sql<string | null>`null` })
    .from(channels).where(eq(channels.workspaceId, workspaceId)).orderBy(desc(channels.createdAt));
}
export function boardInboxRows(database: Pick<typeof db, "select">, workspaceId: string, reveal: boolean) {
  return database.select({ ...getTableColumns(agentInboxes), token: reveal ? agentInboxes.token : sql<string | null>`null` })
    .from(agentInboxes).where(eq(agentInboxes.workspaceId, workspaceId)).orderBy(desc(agentInboxes.createdAt));
}
