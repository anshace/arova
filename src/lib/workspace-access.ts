import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { workspaces } from "@/db/schema";
import { readActor } from "./auth-sessions.ts";
import { cookieName } from "./board-core.ts";
import { decideWorkspaceAccess, type WorkspaceAccessMode } from "./workspace-access-policy.ts";

/** Resolve a real workspace before reading files/data, writing, or making paid provider calls. */
export async function authorizeWorkspace(mode: WorkspaceAccessMode) {
  const actor = await readActor();
  const requireSignin = process.env.REQUIRE_SIGNIN === "1";
  const demoCookie = !actor && !requireSignin ? (await cookies()).get(cookieName)?.value : undefined;
  const decision = decideWorkspaceAccess(actor, demoCookie, requireSignin, mode);
  if (!decision.ok) return decision;
  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, decision.workspaceId)).limit(1);
  if (!workspace) return { ok: false as const, status: 401 as const, error: "Workspace not found." };
  // Use the stored UUID (canonical casing) for database and filesystem lookups alike.
  return { ok: true as const, workspaceId: workspace.id, workspace };
}
