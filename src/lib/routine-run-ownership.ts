/** A routine marker is presentation; only its exact durable run claim may release it. */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { events,jobs,messages,routines,routineRunClaims,runQueueAttempts,runs,runSteps } from "../db/schema.ts";
import { nextFatigue } from "./fatigue.ts";
import { withRunAttempt, type RunQueueClaim } from "./queue-run-ownership.ts";
type Database=Pick<NodePgDatabase,"insert"|"update"|"select"|"transaction">;
type Writer=Pick<NodePgDatabase,"select"|"insert"|"update">;
type Identity={workspaceId:string;routineId:string;runId:string};
type Routine=typeof routines.$inferSelect;
const held=(r:Identity)=>and(eq(routineRunClaims.workspaceId,r.workspaceId),eq(routineRunClaims.routineId,r.routineId),eq(routineRunClaims.runId,r.runId));
const scopedRun=(r:Identity)=>and(eq(runs.id,r.runId),eq(runs.workspaceId,r.workspaceId),eq(runs.routineId,r.routineId));
const scopedRoutine=(r:Pick<Identity,"workspaceId"|"routineId">)=>and(eq(routines.id,r.routineId),eq(routines.workspaceId,r.workspaceId));

/** Only a definite pre-dispatch refusal may terminalize an unstarted queue attempt. */
export class RoutineAdmissionRefused extends Error {}
export class RoutineQueueOwnershipUnconfirmed extends Error {
  constructor() { super("The original queue attempt no longer has a confirmed lease. Inspect the recorded run."); }
}

export async function startRoutineRun(database:Database, workspaceId:string, routine:Routine, values:typeof runs.$inferInsert, claim?:RunQueueClaim) {
  const create=async(tx:Writer)=>{
    const [available]=await tx.select({id:routines.id}).from(routines).where(and(scopedRoutine({workspaceId,routineId:routine.id}),
      eq(routines.agentId,routine.agentId),values.initiator==="person"?undefined:eq(routines.enabled,true),sql`${routines.lastStatus} is distinct from 'RUNNING'`)).limit(1).for("update");
    if(!available)throw new RoutineAdmissionRefused("This routine is unavailable or already running. Inspect its current run.");
    const [record]=await tx.insert(runs).values({...values,workspaceId,routineId:routine.id,agentId:routine.agentId})
      .onConflictDoNothing({target:[runs.workspaceId,runs.idempotencyKey]}).returning();
    if(!record)throw new RoutineAdmissionRefused("A run for this request already exists. No new run was admitted.");
    const [owned]=await tx.insert(routineRunClaims).values({workspaceId,routineId:routine.id,runId:record.id})
      .onConflictDoNothing({target:routineRunClaims.routineId}).returning({id:routineRunClaims.runId});
    if(!owned)throw new RoutineAdmissionRefused("The routine already has an admitted run.");
    await tx.update(routines).set({lastStatus:"RUNNING"}).where(scopedRoutine({workspaceId,routineId:routine.id}));
    return [record];
  };
  const [row]=claim?await withRunAttempt(database,workspaceId,claim,create):await database.transaction(create);
  return row;
}

/** Linearize admission against a recorded stop. No provider work under the lock. A request
 * admitted before the stop may still complete and its actual recorded usage is preserved. */
export function admitRoutineDispatch(database:Database,r:Identity,provider:string,kind:"catalog"|"completion"="completion") {
  return database.transaction(async tx=>{
    // An immutable link appears in the same transaction as its run. Job before run
    // matches queued creation; cancellation never locks a job and providers run outside.
    const [link]=await tx.select({job:runQueueAttempts.jobId,worker:runQueueAttempts.workerId,attempt:runQueueAttempts.attempt})
      .from(runQueueAttempts).where(and(eq(runQueueAttempts.workspaceId,r.workspaceId),eq(runQueueAttempts.runId,r.runId))).limit(1);
    const owner=link?and(eq(jobs.id,link.job),eq(jobs.workspaceId,r.workspaceId),inArray(jobs.kind,["routine","manual_run"]),
      eq(jobs.status,"RUNNING"),eq(jobs.workerId,link.worker),eq(jobs.attempts,link.attempt)):undefined;
    if(link){
      const [job]=await tx.select({id:jobs.id}).from(jobs).where(owner).limit(1).for("update");
      if(!job)throw new RoutineQueueOwnershipUnconfirmed();
    }
    const [current]=await tx.select({id:runs.id}).from(runs).where(and(scopedRun(r),eq(runs.status,"RUNNING"))).limit(1).for("update");
    if(!current)return false;
    const [claim]=await tx.select({id:routineRunClaims.runId}).from(routineRunClaims).where(held(r)).limit(1);
    if(!claim)return false;
    if(link){
      // A wait on either lock can outlast the lease. Do not use statement-start time.
      const [live]=await tx.select({valid:sql<boolean>`${jobs.leaseUntil} > clock_timestamp()`}).from(jobs).where(owner).limit(1);
      if(live?.valid!==true)throw new RoutineQueueOwnershipUnconfirmed();
    }
    await tx.insert(runSteps).values({workspaceId:r.workspaceId,runId:r.runId,title:kind==="completion"?"Model request admitted":"Model catalog lookup admitted",detail:provider});
    return true;
  });
}

type Reply={content:string;metadata:Record<string,unknown>};
export function settleRoutineRun(database:Database, r:Identity, routine:Routine, args:{status:string;summary:string;manual:boolean;nextRun:Date|null;reply?:Reply}) {
  return database.transaction(async tx=>{
    const [current]=await tx.select({status:runs.status,summary:runs.summary}).from(runs).where(scopedRun(r)).limit(1).for("update");
    if(!current || current.status!=="RUNNING")return {stored:false,status:current?.status??"UNKNOWN",summary:current?.summary??"The recorded run is unavailable."};
    const [owner]=await tx.select({id:routineRunClaims.runId}).from(routineRunClaims).where(held(r)).limit(1).for("update");
    if(!owner)return {stored:false,status:"UNKNOWN",summary:"The routine claim changed; inspect the saved run."};
    const now=new Date(), f=nextFatigue(args.status,routine.failStreak,true);
    await tx.update(runs).set({status:args.status,summary:args.summary,completedAt:now}).where(scopedRun(r));
    await tx.update(routines).set({lastStatus:args.status,...(args.manual?{lastRunAt:now}:{nextRunAt:args.nextRun??routine.nextRunAt,failStreak:f.streak,...(f.off?{enabled:false}:{})})}).where(scopedRoutine(r));
    await tx.delete(routineRunClaims).where(held(r));
    if(args.reply)await tx.insert(messages).values({workspaceId:r.workspaceId,agentId:routine.agentId,role:"assistant",kind:"message",...args.reply});
    await tx.insert(events).values({workspaceId:r.workspaceId,agentId:routine.agentId,type:"routine.ran",detail:`${routine.name}: ${args.status.toLowerCase()}${args.manual?" (run now)":""}`});
    if(!args.manual && (f.message==="first" || f.message==="final")){
      const content=f.message==="first"
        ? `${routine.name} did not produce an answer: ${args.summary} This is the first failure since it last worked. Nine more in a row and the routine switches itself off.`
        : `${routine.name} has failed ${f.streak} runs in a row and is switched off. Last failure: ${args.summary}`;
      await tx.insert(messages).values({workspaceId:r.workspaceId,agentId:routine.agentId,role:"assistant",content,kind:"message",metadata:{fatigue:f.message,routineId:r.routineId,runId:r.runId,scheduled:true}});
      if(f.message==="final")await tx.insert(events).values({workspaceId:r.workspaceId,agentId:routine.agentId,type:"routine.fatigued",detail:`${routine.name}: switched off after ${f.streak} consecutive failures`});
    }
    return {stored:true,status:args.status,summary:args.summary};
  });
}

export async function cancelRecordedRun(database:Database,workspaceId:string,runId:string) {
  const summary="Stop recorded. Work already admitted may still finish. Review the recorded steps and usage; an absent entry is not proof that nothing happened.";
  await database.transaction(async tx=>{
    const [run]=await tx.update(runs).set({status:"CANCELLED",completedAt:new Date(),summary})
      .where(and(eq(runs.workspaceId,workspaceId),eq(runs.id,runId),eq(runs.status,"RUNNING"))).returning();
    if(!run)throw Error("This run is unavailable or no longer running.");
    if(run.routineId){
      const r={workspaceId,runId,routineId:run.routineId};
      const [claim]=await tx.select({id:routineRunClaims.runId}).from(routineRunClaims).where(held(r)).limit(1).for("update");
      if(claim){
        await tx.update(routines).set({lastStatus:"CANCELLED"}).where(scopedRoutine(r));
        await tx.delete(routineRunClaims).where(held(r));
      }
    }
    await tx.insert(runSteps).values({workspaceId,runId,title:"Run cancelled",detail:summary,status:"CANCELLED"});
    await tx.insert(events).values({workspaceId,agentId:run.agentId,type:"run.cancelled",detail:run.title});
  });
}
