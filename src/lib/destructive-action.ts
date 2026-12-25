/** A confirmation binds its resource kind to exactly one server action and identifier.
 * Never infer the kind from an ID or display name, and never default to deleting an agent. */
const SPECS = {
  agent: {
    action: "deleteAgent", key: "agentId", verb: "Delete", success: "Agent deleted",
    description: "The agent is removed from the board and its scheduled routines are disabled. The team and other agents stay.",
  },
  team: {
    action: "deleteTeam", key: "teamId", verb: "Delete", success: "Team deleted",
    description: "The team, reporting lines, team-channel posts, memories, triggers, channels and team-linked skills are removed. Its agents move to the bench with their individual threads intact.",
  },
  channel: {
    action: "deleteChannel", key: "channelId", verb: "Delete", success: "Channel deleted",
    description: "This channel and its delivery history are removed. New deliveries through it and its inbound token stop working. Remote webhook or bot settings are not deleted.",
  },
  channelConnection: {
    action: "revokeChannelConnection", key: "connectionId", verb: "Revoke", success: "Slack connection revoked",
    description: "The Slack connection and its sealed credentials are removed from Arova. New events through this connection stop. This does not uninstall the Slack app or revoke credentials at Slack.",
  },
  routine: {
    action: "deleteRoutine", key: "routineId", verb: "Delete", success: "Routine deleted",
    description: "The routine is removed and future scheduled runs stop. Previously recorded runs remain in the audit.",
  },
  eval: {
    action: "deleteEvalTask", key: "taskId", verb: "Delete", success: "Eval task deleted",
    description: "The eval task and its measured results are removed. The underlying runs remain in the audit.",
  },
  suite: {
    action: "deleteSuite", key: "suiteId", verb: "Delete", success: "Suite deleted",
    description: "The eval suite and its suite-run history are removed. Individual eval tasks and their measured results stay.",
  },
  research: {
    action: "deleteResearchProject", key: "projectId", verb: "Delete", success: "Project deleted",
    description: "The research project and all of its sources and findings are removed. Its assigned agents and team stay.",
  },
  sandbox: {
    action: "resetSandbox", key: "agentId", verb: "Reset", success: "Sandbox workspace reset",
    description: "The agent's sandbox workspace is deleted. Its stored runs and audit rows stay. The next command starts from an empty workspace.",
  },
  goal: {
    action: "deleteGoal", key: "goalId", verb: "Delete", success: "Goal deleted",
    description: "The goal is removed and its future scheduled checks stop. Linked watches are detached and may continue checking independently.",
  },
  watch: {
    action: "deleteWatch", key: "watchId", verb: "Delete", success: "Watch deleted",
    description: "The watch is removed and its future checks stop. Existing attention items and audit history are not erased.",
  },
  skill: {
    action: "deleteSkill", key: "skillId", verb: "Delete", success: "Skill deleted",
    description: "The saved skill and its stored versions are removed. Agents remain but can no longer load this skill.",
  },
  credential: {
    action: "deleteCredential", key: "label", verb: "Delete", success: "Credential deleted",
    description: "The credential is removed from this workspace's vault. Dependent tools or channels may stop authenticating. This does not revoke the credential with its provider.",
  },
  digest: {
    action: "deleteDigest", key: "digestId", verb: "Delete", success: "Digest deleted",
    description: "Future scheduled deliveries from this digest stop. Messages already sent are not recalled.",
  },
  inbox: {
    action: "deleteInbox", key: "inboxId", verb: "Delete", success: "Inbox deleted",
    description: "The agent's inbound webhook stops accepting new messages. The agent and its existing conversation remain.",
  },
} as const;

export type DestructiveKind = keyof typeof SPECS;
export type DestructiveTarget = { kind: DestructiveKind; id: string; name: string };

export function destructivePlan(target: DestructiveTarget) {
  const { action, key, verb, success, description } = SPECS[target.kind];
  return { action, payload: { [key]: target.id }, heading: `${verb} ${target.name}?`, button: verb, success, description };
}
