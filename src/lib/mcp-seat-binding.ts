/** Re-read the exact saved binding just before dispatching an opt-in session call.
 * No credential, endpoint or session identity is persisted by this check. */
import { ownedAgent, vaultBinding } from "@/lib/board-core";
import { normaliseCapabilities } from "@/lib/tools";

type ExpectedBinding = { workspaceId:string; seatId:string; serverName:string; url:string; credential?:string;
  authorization?:string; permissionMode:string; requireToolLoop?: boolean; credentialId?: string };
export async function currentMcpSessionBinding(expected:ExpectedBinding) {
  try {
    const seat=await ownedAgent(expected.workspaceId,expected.seatId);
    const caps=normaliseCapabilities(seat.capabilities);
    if(caps.permissionMode!==expected.permissionMode) return false;
    const matches=caps.mcpServers.filter(s=>s.name===expected.serverName && s.transport==="http" && s.url);
    if(matches.length!==1) return false;
    const [server]=matches;
    if (expected.requireToolLoop && (seat.status !== "ACTIVE" || !caps.toolLoop || !server.modelSession ||
        !caps.mcpServers.filter(s=>s.transport==="http" && s.url).slice(0,3).includes(server))) return false;
    if(!server.ephemeralSession || server.url!==expected.url || server.credential!==expected.credential) return false;
    const active=await vaultBinding(expected.workspaceId,server.credential);
    return (!server.credential || !!active) && active?.authorization===expected.authorization
      && (!expected.requireToolLoop || active?.id===expected.credentialId);
  } catch { return false; }
}
