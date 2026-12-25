/** Opaque run-start identity; no raw prompt, answer, private endpoint, key, or environment blob in stored evidence. */
import { createHash } from "node:crypto";
import type { ProviderProfile } from "./model-gateway.ts";

type Task = { id: string; prompt: string; expected: string };
type CaseInput = { workspaceId:string; suiteId:string; taskIds:readonly string[]; callCeiling:number; tasks:readonly Task[] };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digest = (tuple:unknown[]) => createHash("sha256").update(JSON.stringify(tuple)).digest("hex");

/** Invalid/oversized legacy input stays unknown, not a digest of a truncated or guessed snapshot. */
export function benchmarkCaseId({workspaceId,suiteId,taskIds,callCeiling,tasks}:CaseInput):string|null {
  if (!uuid.test(workspaceId)||!uuid.test(suiteId)||taskIds.length>50||tasks.length>50||
      !Number.isInteger(callCeiling)||callCeiling<1||callCeiling>50||new Set(taskIds).size!==taskIds.length||
      taskIds.some(id=>!uuid.test(id))) return null;
  const byId = new Map(tasks.map(t=>[t.id,t]));
  if (byId.size!==tasks.length||tasks.some(t=>!taskIds.includes(t.id)||typeof t.prompt!=="string"||
      typeof t.expected!=="string"||t.prompt.length>4000||t.expected.length>500)) return null;
  return digest(["arova.eval.cases.v1",workspaceId,suiteId,callCeiling,taskIds.map(id=>{
    const task=byId.get(id); return task?[id,task.prompt,task.expected]:[id,null];
  })]);
}

/** The operator rotates an opaque UUID when the deployment/endpoint/weights/configuration changes.
 * Providers resolving a model dynamically cannot establish stable model identity at run start. */
export function benchmarkDeploymentRevision(profile: Pick<ProviderProfile,"name"|"model"|"configured"|"modelPinned">, revision:string|undefined) {
  return revision&&uuid.test(revision)&&profile.configured&&profile.modelPinned===true&&profile.name!=="local"&&
    profile.name.length>0&&profile.name.length<=100&&profile.model.length>0&&profile.model.length<=256 ? revision.toLowerCase():null;
}
export function benchmarkContextId(input:{workspaceId:string;agentId:string;agentVersionId:string;system:string;maxTokens:number;
    profile:Pick<ProviderProfile,"name"|"model"|"configured"|"modelPinned">; revision:string|undefined}):string|null {
  const rev=benchmarkDeploymentRevision(input.profile,input.revision);
  if (!rev||![input.workspaceId,input.agentId,input.agentVersionId].every(v=>uuid.test(v))||
      input.system.length>131072||!Number.isSafeInteger(input.maxTokens)||input.maxTokens<1) return null;
  return digest(["arova.eval.context.v1",input.workspaceId,input.agentId,input.agentVersionId,input.system,
    input.maxTokens,input.profile.name,input.profile.model,rev]);
}
