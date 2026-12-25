/** Pin a single seat snapshot for every attempt in a comparable suite. Fail closed to unknown when unconfigured. */
import { ensureAgentVersion, type VersionedAgent } from "@/lib/versions-drizzle";
import { normaliseCapabilities, tokenBudgetFor } from "@/lib/tools";
import type { ProviderProfile } from "./model-gateway.ts";
import { benchmarkContextId, benchmarkDeploymentRevision } from "./eval-benchmark.ts";

export async function captureSuiteContext(agent:VersionedAgent,profile:ProviderProfile,system:string) {
  const revision=process.env.EVAL_BENCHMARK_DEPLOYMENT_REVISION;
  if (!benchmarkDeploymentRevision(profile,revision)) return {agentVersionId:undefined, benchmarkContextId:null};
  const agentVersionId=await ensureAgentVersion(agent);
  return { agentVersionId, benchmarkContextId:benchmarkContextId({workspaceId:agent.workspaceId,agentId:agent.id,agentVersionId,
    system,maxTokens:tokenBudgetFor(normaliseCapabilities(agent.capabilities)),profile,revision}) };
}
