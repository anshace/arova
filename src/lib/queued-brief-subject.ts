/** Distinct producers intentionally store different subjects. Never reinterpret a channel or
 * trigger as a team, or resolve a connection token just because a payload contains an ID. */
import { and, eq, isNull } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { agents, channelConnections, channels, routines, teams, triggers } from "../db/schema.ts";
import { queuedSubjectReference } from "./queued-delivery-subject.ts";

type Database = Pick<NodePgDatabase, "select">;
export async function queuedRoutine(database: Database, workspaceId: string, subject: string|null, ref: unknown, manual: boolean) {
  const id=queuedSubjectReference(subject,ref);
  if(!id) return null;
  // An explicit Run now may run an unscheduled routine; it may not run a paused/deleted seat.
  const [selected]=await database.select({routine:routines}).from(routines)
    .innerJoin(agents,and(eq(agents.id,routines.agentId),eq(agents.workspaceId,workspaceId),eq(agents.status,"ACTIVE"),isNull(agents.deletedAt)))
    .where(and(eq(routines.id,id),eq(routines.workspaceId,workspaceId),manual ? undefined : eq(routines.enabled,true))).limit(1);
  return selected?.routine ?? null;
}

export async function activeSlackConnection(database: Database, workspaceId: string, teamId: string, connectionId: string) {
  const [row]=await database.select().from(channelConnections).where(and(eq(channelConnections.id,connectionId),
    eq(channelConnections.workspaceId,workspaceId),eq(channelConnections.teamId,teamId),eq(channelConnections.kind,"slack"),eq(channelConnections.enabled,true))).limit(1);
  return row ?? null;
}
type Job = {workspaceId:string; subjectId:string|null; createdBy:string|null; payload:Record<string,unknown>};
export async function queuedBrief(database: Database, job: Job) {
  const {workspaceId,subjectId,createdBy,payload}=job;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const teamId=queuedSubjectReference(null,payload.teamId);
  if(!teamId || typeof payload.text!=="string" || !payload.text.trim() || (payload.key!=null && typeof payload.key!=="string")) return null;
  const subject=queuedSubjectReference(subjectId,null);
  if(!subject || (createdBy!=="trigger" && payload.triggerId!=null) || (createdBy!=="slack" && payload.slack!=null)) return null;
  let triggerId: string|null=null;
  let slack: {connectionId:string;channel:string;threadTs:string|null}|null=null;
  if(createdBy==="trigger"){
    triggerId=queuedSubjectReference(subject,payload.triggerId);
    if(!triggerId) return null;
    const [row]=await database.select({id:triggers.id}).from(triggers).where(and(eq(triggers.id,triggerId),eq(triggers.workspaceId,workspaceId),
      eq(triggers.teamId,teamId),eq(triggers.enabled,true))).limit(1);
    if(!row) return null;
  } else if(createdBy==="email" || createdBy==="telegram"){
    const [row]=await database.select({id:channels.id}).from(channels).where(and(eq(channels.id,subject),eq(channels.workspaceId,workspaceId),
      eq(channels.teamId,teamId),eq(channels.kind,createdBy),eq(channels.enabled,true))).limit(1);
    if(!row) return null;
  } else if(createdBy==="slack"){
    if(subject!==teamId || !payload.slack || typeof payload.slack!=="object" || Array.isArray(payload.slack)) return null;
    const p=payload.slack as Record<string,unknown>;
    const connectionId=queuedSubjectReference(null,p.connectionId);
    if(!connectionId || typeof p.channel!=="string" || !p.channel || !(p.threadTs==null || typeof p.threadTs==="string")) return null;
    // Identity only. Recheck live connection and fetch the sealed token only when delivering.
    const [connection]=await database.select({id:channelConnections.id}).from(channelConnections).where(and(eq(channelConnections.id,connectionId),
      eq(channelConnections.workspaceId,workspaceId),eq(channelConnections.teamId,teamId),eq(channelConnections.kind,"slack"),eq(channelConnections.enabled,true))).limit(1);
    if(!connection) return null;
    slack={connectionId,channel:p.channel,threadTs:p.threadTs??null};
  } else return null;
  const [team]=await database.select().from(teams).where(and(eq(teams.id,teamId),eq(teams.workspaceId,workspaceId))).limit(1);
  if(!team) return null;
  return {team,text:payload.text,key:typeof payload.key==="string"?payload.key:undefined,triggerId,slack};
}
