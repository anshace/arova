import { randomBytes } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { db } from "../db/index.ts";
import { events, memberships, sessions, workspaces } from "../db/schema.ts";
import { hashSessionToken } from "./auth-admission.ts";
import { lockMembershipMutations, membershipLockBusy } from "./auth-membership-lock.ts";
import { MEMBER_ROLES } from "./auth-membership.ts";

type Database = Pick<typeof db, "transaction">;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Source = { userId: string; workspaceId: string };
type Refusal = { ok: false; status: 400 | 403 | 409; error: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = [...MEMBER_ROLES];

/** The caller supplies an already verified current actor. Scope the list by that user's active
 * memberships, never a destination supplied by the browser; if the source was revoked, return none. */
export async function listAuthenticatedWorkspaces(database: Pick<typeof db, "select">, source: Source) {
  const rows = await database.select({ id: workspaces.id, name: workspaces.name, pausedAt: workspaces.pausedAt, role: memberships.role })
    .from(memberships).innerJoin(workspaces, eq(memberships.workspaceId, workspaces.id))
    .where(and(eq(memberships.userId, source.userId), isNull(memberships.removedAt), inArray(memberships.role, ROLES)))
    .orderBy(asc(memberships.addedAt), asc(workspaces.id));
  if (!rows.some(row => row.id === source.workspaceId)) return [];
  return rows.map(row => ({ id: row.id, name: row.name, role: row.role === "member" ? "operator" : row.role, paused: !!row.pausedAt }));
}

const denied = (): Refusal => ({ ok: false, status: 403, error: "An active authorized session is required." });
class SessionChanged extends Error {}

/** Read and lock the exact browser session, not all sessions for the user. */
function lockSession(tx: Tx, rawToken: string, source: Source) {
  return tx.select({ id: sessions.id, userId: sessions.userId, workspaceId: sessions.workspaceId, expiresAt: sessions.expiresAt }).from(sessions)
    .where(and(eq(sessions.tokenHash, hashSessionToken(rawToken)), eq(sessions.userId, source.userId), eq(sessions.workspaceId, source.workspaceId), gt(sessions.expiresAt, sql`statement_timestamp()`)))
    .limit(1).for("update");
}

function lockMemberships(tx: Tx, userId: string, workspaceIds: string[]) {
  // A stable order also avoids opposing workspace-switch transactions locking membership rows in reverse order.
  return tx.select({ workspaceId: memberships.workspaceId, role: memberships.role }).from(memberships)
    .where(and(eq(memberships.userId, userId), inArray(memberships.workspaceId, workspaceIds), isNull(memberships.removedAt)))
    .orderBy(asc(memberships.workspaceId)).for("update");
}

export const DORMANT_RESTORE_STATES = {
  agentStatus: "PAUSED" as const,
  routineEnabled: false,
  goalStatus: "paused" as const,
  watchEnabled: false,
  skillStatus: "draft" as const,
};

/** Restore records as history; never recreate an in-flight job from an imported run or proposal. */
export function restoredRunStatus(status: unknown): string {
  return typeof status === "string" && ["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "SKIPPED"].includes(status) ? status : "CANCELLED";
}

/** A restored proposal is historical text, not a new approval/action card. */
export function restoredMessageKind(): "message" { return "message"; }

/**
 * Private transaction boundary for an owner-approved restore. The caller validates and remaps the
 * complete file before entering, and persistRows writes only dormant data using this transaction.
 * Do not switch the browser's tenant here. A separate explicit, membership-checked action can
 * select the destination or return to the source without changing any other session.
 */
export async function createRestoredWorkspace<T>(
  database: Database,
  source: Source,
  rawToken: string | undefined,
  draft: { name: string; timezone: string; messageCount: number; attachmentOmissions?: number; historyOmissions?: number },
  persistRows: (tx: Tx, workspaceId: string) => Promise<T>,
): Promise<Refusal | { ok: true; workspaceId: string; sourceWorkspaceId: string; result: T }> {
  if (!rawToken) return denied();
  try {
    return await database.transaction(async (tx) => {
      const [session] = await lockSession(tx, rawToken, source);
      if (!session) return denied();
      const [membership] = await lockMemberships(tx, source.userId, [source.workspaceId]);
      if (membership?.role !== "owner") return denied();

      const [workspace] = await tx.insert(workspaces).values({ name: draft.name, timezone: draft.timezone, pausedAt: new Date() }).returning({ id: workspaces.id });
      await tx.insert(memberships).values({ workspaceId: workspace.id, userId: session.userId, role: "owner" });
      const result = await persistRows(tx, workspace.id);
      // A long restore must not complete under a session that expired while writing its rows.
      const [active] = await tx.select({ id: sessions.id }).from(sessions)
        .where(and(eq(sessions.id, session.id), eq(sessions.tokenHash, hashSessionToken(rawToken)), gt(sessions.expiresAt, sql`statement_timestamp()`))).limit(1);
      if (!active) throw new SessionChanged();
      await tx.insert(events).values({ workspaceId: workspace.id, agentId: null, type: "workspace.imported", detail: `Restored ${draft.messageCount} message(s) into a paused workspace; automation remains disabled. ${draft.attachmentOmissions ?? 0} attachment reference(s) omitted; ${draft.historyOmissions ?? 0} historical reference(s) omitted.` });
      return { ok: true as const, workspaceId: workspace.id, sourceWorkspaceId: source.workspaceId, result };
    });
  } catch (error) {
    if (error instanceof SessionChanged) return { ok: false, status: 409, error: "Your session expired during restore. Nothing was restored; sign in and retry." };
    throw error; // Caller reports a generic restore failure; never echo database row contents.
  }
}

type SwitchResult = Refusal | { ok: true; workspaceId: string; unchanged: true } | { ok: true; workspaceId: string; unchanged: false; token: string; expiresAt: Date };

/** Explicit switch between the current user's active memberships. Rotate only the current session. */
export async function switchAuthenticatedWorkspace(database: Database, source: Source, rawToken: string | undefined, targetWorkspaceId: string): Promise<SwitchResult> {
  if (!rawToken) return denied();
  if (!UUID.test(targetWorkspaceId)) return { ok: false, status: 400, error: "Select a valid workspace." };
  try {
    return await database.transaction(async (tx): Promise<SwitchResult> => {
      await lockMembershipMutations(tx);
      const [session] = await lockSession(tx, rawToken, source);
      if (!session) return denied();
      const active = await lockMemberships(tx, source.userId, [...new Set([source.workspaceId, targetWorkspaceId])]);
      const current = active.find(row => row.workspaceId === source.workspaceId);
      const target = active.find(row => row.workspaceId === targetWorkspaceId);
      if (!current || !target || !ROLES.some(role => role === current.role) || !ROLES.some(role => role === target.role)) return denied();
      if (source.workspaceId === targetWorkspaceId) return { ok: true, workspaceId: targetWorkspaceId, unchanged: true };

      const token = randomBytes(32).toString("base64url");
      const [switched] = await tx.update(sessions).set({ workspaceId: targetWorkspaceId, tokenHash: hashSessionToken(token), lastUsedAt: new Date() })
        .where(and(eq(sessions.id, session.id), eq(sessions.userId, source.userId), eq(sessions.workspaceId, source.workspaceId), eq(sessions.tokenHash, hashSessionToken(rawToken)), gt(sessions.expiresAt, sql`statement_timestamp()`)))
        .returning({ expiresAt: sessions.expiresAt });
      if (!switched) throw new SessionChanged();
      return { ok: true, workspaceId: targetWorkspaceId, unchanged: false, token, expiresAt: switched.expiresAt };
    });
  } catch (error) {
    if (error instanceof SessionChanged) return { ok: false, status: 409, error: "Your session changed or expired. Sign in and retry." };
    if (membershipLockBusy(error)) return { ok: false, status: 409, error: "Workspace membership is busy. Wait a moment and try again." };
    throw error;
  }
}
