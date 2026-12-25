/** Re-read the exact saved binding just before dispatching an opt-in session call.
 * No credential, endpoint or session identity is persisted by this check. */
import { ownedAgent, vaultAuthorization } from "@/lib/board-core";
import { normaliseCapabilities } from "@/lib/tools";

type ExpectedBinding = { workspaceId:string; seatId:string; serverName:string; url:string; credential?:string;
  authorization?:string; permissionMode:string; requireToolLoop?: false };
export async function currentMcpSessionBinding(expected:ExpectedBinding) {
  try {
    const seat=await ownedAgent(expected.workspaceId,expected.seatId);
    const caps=normaliseCapabilities(seat.capabilities);
    if(caps.permissionMode!==expected.permissionMode) return false;
    const matches=caps.mcpServers.filter(s=>s.name===expected.serverName && s.transport==="http" && s.url);
    if(matches.length!==1) return false;
    const [server]=matches;
    if(!server.ephemeralSession || server.url!==expected.url || server.credential!==expected.credential) return false;
    const active=await vaultAuthorization(expected.workspaceId,server.credential);
    return (!server.credential || !!active) && active===expected.authorization;
  } catch { return false; }
}
