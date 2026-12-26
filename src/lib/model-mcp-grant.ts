/** Only stored for the lifetime of this reply, never on the tool definitions sent to a model. */
import { openMcpInvocation, type McpEndpoint, type McpOperationScope, type McpTool } from "./mcp.ts";
export type ModelSessionGrant = ReturnType<typeof modelSessionGrant>;

/** Keep duplicate identities ambiguous even when their classifications differ. */
export function advertisedSessionReads(tools: readonly McpTool[]) {
  const counts = new Map<string, number>();
  for (const t of tools) counts.set(t.name, (counts.get(t.name) ?? 0) + 1);
  return tools.filter(t => t.risk === "READ" && counts.get(t.name) === 1);
}

/** No transport session crosses the model round trip. Only its original authorization and
 * scope are closed over on the server, so a replacement credential/binding cannot be silently used.
 * Local invalidation prevents another model step from replaying an uncertain dispatch. */
export function modelSessionGrant(endpoint: McpEndpoint, authorization: string | undefined, scope: McpOperationScope) {
  if (!endpoint.ephemeralSession || !scope.grantIsCurrent) throw new Error("Missing MCP model session grant");
  let invalidated = false;
  const matches = (caller: Pick<McpOperationScope, "workspaceId" | "seatId">) =>
    caller.workspaceId === scope.workspaceId && caller.seatId === scope.seatId;
  return {
    async open(caller: Pick<McpOperationScope, "workspaceId" | "seatId">) {
      if (!matches(caller)) throw new Error("MCP model grant belongs to another scope");
      if (invalidated) throw new Error("MCP model session is no longer available for this reply");
      return openMcpInvocation(endpoint, authorization, scope);
    },
    async call(inv: Awaited<ReturnType<typeof openMcpInvocation>>, name: string, args: Record<string, unknown>, caller: Pick<McpOperationScope, "workspaceId" | "seatId">) {
      if (!matches(caller)) throw new Error("MCP model grant belongs to another scope");
      if (invalidated) throw new Error("MCP model session is no longer available for this reply");
      if (!advertisedSessionReads(inv.tools).some(t => t.name === name)) throw new Error("Tool is not an unambiguous read");
      try { return await inv.call(name, args, caller); } catch (error) { invalidated = true; throw error; }
    },
  };
}
