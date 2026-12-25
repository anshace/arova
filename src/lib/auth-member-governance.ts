import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { db } from "../db/index.ts";
import { events, memberships, sessions } from "../db/schema.ts";
import { hashSessionToken } from "./auth-admission.ts";
import { lockMembershipMutations, membershipLockBusy } from "./auth-membership-lock.ts";
import { MEMBER_ROLES, type MemberRole } from "./auth-membership.ts";

type Actor = { userId: string; workspaceId: string; role: string };
type Command = { kind: "remove"; userId: string } | { kind: "role"; userId: string; role: MemberRole };
type Result = { ok: true } | { ok: false; error: string };
const OWNER_REQUIRED = "An active owner session is required to change workspace memberships.";
const RETRY = "Workspace membership is busy or changed. Refresh and try again.";
const refuse = (error: string): Result => ({ ok: false, error });
class MembershipChanged extends Error {}

/** Protect the final owner and recheck the exact currently authorized actor inside the same
 * transaction that changes a membership, revokes its workspace sessions and writes its audit.
 * Admission and explicit session switching use the same advisory lock. Lock session(s) before
 * membership rows, matching the atomic restore's lock order as well. */
export async function governWorkspaceMembership(database: Pick<typeof db, "transaction">, workspaceId: string, actor: Actor, token: string | undefined, command: Command): Promise<Result> {
  if (!token || actor.role !== "owner" || actor.workspaceId !== workspaceId) return refuse(OWNER_REQUIRED);
  const targetUserId = command.userId.toLowerCase();
  if (command.kind === "remove" && targetUserId === actor.userId) return refuse("You cannot remove your own membership. Another owner must remove it.");
  if (command.kind === "role" && !MEMBER_ROLES.includes(command.role)) return refuse("That membership role is invalid.");

  try {
    return await database.transaction(async (tx): Promise<Result> => {
      await lockMembershipMutations(tx);
      const hash = hashSessionToken(token);
      const currentSession = and(eq(sessions.tokenHash, hash), eq(sessions.userId, actor.userId), gt(sessions.expiresAt, sql`statement_timestamp()`));
      const sessionPredicate = command.kind === "remove" ? or(currentSession, eq(sessions.userId, targetUserId)) : currentSession;
      const lockedSessions = await tx.select({ id: sessions.id, userId: sessions.userId, tokenHash: sessions.tokenHash }).from(sessions)
        .where(and(eq(sessions.workspaceId, workspaceId), sessionPredicate)).orderBy(asc(sessions.id)).for("update");
      const current = lockedSessions.find(row => row.userId === actor.userId && row.tokenHash === hash);
      if (!current) return refuse(OWNER_REQUIRED);

      const active = await tx.select({ id: memberships.id, userId: memberships.userId, role: memberships.role }).from(memberships)
        .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.userId, [...new Set([actor.userId, targetUserId])]), isNull(memberships.removedAt)))
        .orderBy(asc(memberships.userId)).for("update");
      if (active.find(row => row.userId === actor.userId)?.role !== "owner") return refuse(OWNER_REQUIRED);
      const target = active.find(row => row.userId === targetUserId);
      if (!target) return refuse("That person is not an active member of this workspace.");
      if (command.kind === "role" && target.role === command.role) return { ok: true };

      // The same lock serializes sign-ins and all role/removal writers. Recount under that lock
      // using actual active owner memberships, not the role captured at request start.
      if (target.role === "owner" && (command.kind === "remove" || command.role !== "owner")) {
        const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(memberships)
          .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, "owner"), isNull(memberships.removedAt)));
        if (count <= 1) return refuse("The last owner cannot be removed or demoted. Promote another active member first.");
      }
      // Membership locks may have waited behind a restore. Refuse an actor whose absolute
      // session expiry elapsed while waiting, before any role change or revocation is written.
      const [stillActive] = await tx.select({ id: sessions.id }).from(sessions)
        .where(and(eq(sessions.id, current.id), eq(sessions.workspaceId, workspaceId), currentSession)).limit(1);
      if (!stillActive) return refuse(OWNER_REQUIRED);
      const targetRow = and(eq(memberships.id, target.id), eq(memberships.workspaceId, workspaceId), eq(memberships.userId, targetUserId), isNull(memberships.removedAt));
      if (command.kind === "remove") {
        const [removed] = await tx.update(memberships).set({ removedAt: new Date() }).where(targetRow).returning({ id: memberships.id });
        if (!removed) throw new MembershipChanged();
        // No other workspace's sessions are touched. Switch/admission share the lock so no
        // session can be moved into this membership between selecting and revoking its sessions.
        await tx.delete(sessions).where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.userId, targetUserId)));
        await tx.insert(events).values({ workspaceId, agentId: null, type: "person.removed", detail: "A person was removed and their workspace sessions ended" });
      } else {
        const [updated] = await tx.update(memberships).set({ role: command.role }).where(targetRow).returning({ id: memberships.id });
        if (!updated) throw new MembershipChanged();
        await tx.insert(events).values({ workspaceId, agentId: null, type: "person.role", detail: command.role });
      }
      return { ok: true };
    });
  } catch (error) {
    if (error instanceof MembershipChanged || membershipLockBusy(error)) return refuse(RETRY);
    // A driver error may include query parameters. Return a generic failure after rollback.
    console.error("Workspace membership transaction failed.");
    return refuse("The membership change did not complete. Refresh and try again.");
  }
}
