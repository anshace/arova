import { sql } from "drizzle-orm";
import type { db } from "../db/index.ts";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Admission, membership governance and explicit session selection share the same short
 * database-only critical section. A long restore is outside this lock; don't wait indefinitely
 * on its session/member rows while blocking other sign-ins or membership work. */
export async function lockMembershipMutations(tx: Tx): Promise<void> {
  await tx.execute(sql`set local lock_timeout = '5s'`);
  await tx.execute(sql`select pg_advisory_xact_lock(1095913302, 1)`);
}
export function membershipLockBusy(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const value = current as { code?: unknown; cause?: unknown };
    if (value.code === "55P03" || value.code === "40P01") return true;
    current = value.cause;
  }
  return false;
}
