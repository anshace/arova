import { sql } from "drizzle-orm";
import type { db } from "../db/index.ts";
import { agents, goals, memories, messages, routines, runs, runSteps, skillVersions, skills, teams, watches } from "../db/schema.ts";
import type { RestorePlan } from "./restore-plan.ts";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const BATCH = 200;
function* chunks<T>(rows: readonly T[]): Generator<T[]> {
  for (let i = 0; i < rows.length; i += BATCH) yield rows.slice(i, i + BATCH);
}
const scoped = <T>(rows: T[], workspaceId: string): (T & { workspaceId: string })[] => rows.map(row => ({ ...row, workspaceId }));

/** Only the calling restore transaction has access to this writer. All IDs were freshly mapped,
 * no conflict is ignored, no imported job/token/credential is created, and every write is awaited. */
export async function persistRestorePlan(tx: Tx, workspaceId: string, plan: RestorePlan): Promise<void> {
  for (const batch of chunks(plan.teams)) await tx.insert(teams).values(scoped(batch, workspaceId));
  // Self-references are filled after every seat exists, irrespective of original record order.
  for (const batch of chunks(plan.agents)) await tx.insert(agents).values(scoped(batch.map(row => ({ ...row, managerId: null })), workspaceId));
  const managers = plan.agents.filter(row => row.managerId);
  for (const batch of chunks(managers)) {
    const values = sql.join(batch.map(row => sql`(${row.id}::uuid, ${row.managerId}::uuid)`), sql`, `);
    await tx.execute(sql`update ${agents} set manager_id = refs.manager_id from (values ${values}) as refs(id, manager_id) where ${agents.id} = refs.id and ${agents.workspaceId} = ${workspaceId}`);
  }
  for (const batch of chunks(plan.messages)) await tx.insert(messages).values(scoped(batch, workspaceId));
  for (const batch of chunks(plan.routines)) await tx.insert(routines).values(scoped(batch, workspaceId));
  for (const batch of chunks(plan.runs)) await tx.insert(runs).values(scoped(batch, workspaceId));
  for (const batch of chunks(plan.steps)) await tx.insert(runSteps).values(scoped(batch, workspaceId));
  for (const batch of chunks(plan.memories)) await tx.insert(memories).values(scoped(batch.map(row => ({ ...row, supersedes: null })), workspaceId));
  const links = plan.memories.filter(row => row.supersedes);
  for (const batch of chunks(links)) {
    const values = sql.join(batch.map(row => sql`(${row.id}::uuid, ${row.supersedes}::uuid)`), sql`, `);
    await tx.execute(sql`update ${memories} set supersedes = refs.supersedes from (values ${values}) as refs(id, supersedes) where ${memories.id} = refs.id and ${memories.workspaceId} = ${workspaceId}`);
  }
  for (const batch of chunks(plan.goals)) await tx.insert(goals).values(scoped(batch, workspaceId));
  for (const batch of chunks(plan.watches)) await tx.insert(watches).values(scoped(batch, workspaceId));
  for (const batch of chunks(plan.skills)) await tx.insert(skills).values(scoped(batch, workspaceId));
  for (const batch of chunks(plan.skillVersions)) await tx.insert(skillVersions).values(batch);
}
