import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { db } from "../db/index.ts";
import { events, memberships, sessions, users, workspaces } from "../db/schema.ts";
import type { Identity } from "./auth-flow.ts";
import type { Actor } from "./auth-sessions.ts";
import { decideSignInMembership } from "./auth-membership.ts";
import type { EnrollmentAttempt } from "./auth-enrollment.ts";
import { lockMembershipMutations, membershipLockBusy } from "./auth-membership-lock.ts";

type Result = { ok: true; actor: Actor; token: string } | { ok: false; error: string };
type VerifiedSignIn = { issuer: string; identity: Identity; claimedWorkspaceId?: string | null; sessionDays: number };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REMOVED = "Your access to this workspace was removed. Contact its owner.";

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "ascii").digest("hex");
}
class AdmissionRefusal extends Error {}

/**
 * Persist only after admission, in one transaction. Serialize the short, database-only sign-in
 * selection/first-owner critical section; IdP network requests have already completed. Every
 * contender re-reads memberships and owners after the transaction-scoped lock is acquired.
 */
export async function persistVerifiedSignIn(database: Pick<typeof db, "transaction">, input: VerifiedSignIn, attempt: EnrollmentAttempt): Promise<Result> {
  const { issuer, identity } = input;
  try {
    return await database.transaction(async (tx): Promise<Result> => {
      // Arova application namespace (AROV, slot 1). No session/user/workspace write on a denied path.
      await lockMembershipMutations(tx);
      const [known] = await tx.select({ id: users.id }).from(users)
        .where(and(eq(users.issuer, issuer), eq(users.subject, identity.subject))).limit(1);

      // Existing active membership wins over every enrollment setting and cookie.
      let workspaceId: string | null = null;
      if (known) {
        const [mine] = await tx.select({ workspaceId: memberships.workspaceId }).from(memberships)
          .where(and(eq(memberships.userId, known.id), isNull(memberships.removedAt))).orderBy(desc(memberships.addedAt)).limit(1);
        if (mine) workspaceId = mine.workspaceId;
        if (!workspaceId && attempt.policy.required) {
          // In the one-workspace production product an allowlist change is not an invitation to
          // evade a removed membership by joining a different or newly bootstrapped workspace.
          const [removed] = await tx.select({ id: memberships.id }).from(memberships)
            .where(and(eq(memberships.userId, known.id), isNotNull(memberships.removedAt))).limit(1);
          if (removed) return { ok: false, error: REMOVED };
        }
      }

      if (!workspaceId) {
        const [owned] = await tx.select({ workspaceId: memberships.workspaceId }).from(memberships)
          .where(and(eq(memberships.role, "owner"), isNull(memberships.removedAt))).orderBy(asc(memberships.addedAt)).limit(1);
        if (owned) workspaceId = owned.workspaceId;
      }
      if (!workspaceId && attempt.policy.required) {
        // If an older installation has an ownerless but occupied workspace, do not silently mint a
        // parallel company. Resolve only an unambiguous workspace; a bootstrap match is still needed.
        const occupied = await tx.selectDistinct({ workspaceId: memberships.workspaceId }).from(memberships)
          .where(isNull(memberships.removedAt)).limit(2);
        if (occupied.length > 1) return { ok: false, error: "Multiple ownerless workspaces exist. Contact the deployment administrator to recover the intended workspace." };
        if (occupied[0]) workspaceId = occupied[0].workspaceId;
      }
      if (!workspaceId && input.claimedWorkspaceId && UUID.test(input.claimedWorkspaceId)) {
        const [found] = await tx.select({ id: workspaces.id }).from(workspaces)
          .where(eq(workspaces.id, input.claimedWorkspaceId)).limit(1);
        if (found) workspaceId = found.id;
      }

      // Lock an existing membership to serialize a concurrent removal with session issuance.
      const [existingMembership] = known && workspaceId
        ? await tx.select().from(memberships)
          .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, known.id))).limit(1).for("update")
        : [];
      const [{ count: ownerCount }] = workspaceId
        ? await tx.select({ count: sql<number>`count(*)::int` }).from(memberships)
          .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, "owner"), isNull(memberships.removedAt)))
        : [{ count: 0 }];
      const admission = decideSignInMembership(existingMembership, ownerCount, attempt);
      if (!admission.ok) return admission;

      const now = new Date();
      const [user] = await tx.insert(users).values({
        issuer, subject: identity.subject, email: identity.email, name: identity.name, picture: identity.picture, lastSeenAt: now,
      }).onConflictDoUpdate({
        target: [users.issuer, users.subject],
        set: { email: identity.email, name: identity.name, picture: identity.picture, lastSeenAt: now },
      }).returning();
      if (!workspaceId) {
        const [fresh] = await tx.insert(workspaces).values({ name: `${identity.name}'s workspace` }).returning();
        workspaceId = fresh.id;
        await tx.insert(events).values({ workspaceId, agentId: null, type: "workspace.created", detail: "Workspace created by sign-in" });
      }
      const { role } = admission;
      if (admission.write === "insert") {
        await tx.insert(memberships).values({ workspaceId, userId: user.id, role });
      } else if (admission.write === "promote" && existingMembership) {
        // Demo-only recovery. A missing row aborts this transaction rather than leaving a partial sign-in.
        const [promoted] = await tx.update(memberships).set({ role: "owner" })
          .where(and(eq(memberships.id, existingMembership.id), isNull(memberships.removedAt))).returning({ id: memberships.id });
        if (!promoted) throw new AdmissionRefusal(REMOVED);
      }
      const token = randomBytes(32).toString("base64url");
      await tx.insert(sessions).values({ userId: user.id, workspaceId, tokenHash: hashSessionToken(token), expiresAt: new Date(now.getTime() + input.sessionDays * 86_400_000) });
      await tx.insert(events).values({
        workspaceId, agentId: null, type: "person.signed_in",
        detail: `${user.name}${role === "owner" && admission.write !== "none" ? " became the owner" : ""}`,
      });
      return { ok: true, token, actor: { userId: user.id, workspaceId, role: role === "member" ? "operator" : role, name: user.name, email: user.email, picture: user.picture } };
    });
  } catch (error) {
    if (error instanceof AdmissionRefusal) return { ok: false, error: error.message };
    if (membershipLockBusy(error)) return { ok: false, error: "Workspace membership is busy. Please retry signing in shortly." };
    throw error;
  }
}
