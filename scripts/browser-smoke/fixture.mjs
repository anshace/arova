const date = "2026-01-02T12:00:00Z";

export const seat = (id, name) => ({
  id, name, role: "Fixture analyst", instructions: "", avatar: "bot", color: "violet",
  status: "ACTIVE", provider: "local", teamId: null, managerId: null, createdAt: date,
  capabilities: { tools: [], deniedTools: [], permissionMode: "default", toolLoop: false, captureMemory: false,
    canConsult: [], canHandoffTo: [], effort: "low", maxTurns: null, modelParams: {}, mcpServers: [], skills: [] },
});

export function boardFixture({ empty = false, twoSeats = false } = {}) {
  const agents = empty ? [] : [seat("desk", "Desk"), ...(twoSeats ? [seat("studio", "Studio")] : [])];
  return {
    workspace: { id: "11111111-1111-4111-8111-111111111111", name: "Synthetic workspace", timezone: "UTC", creatorAgentId: null, retentionEventsDays: null, retentionUsageDays: null },
    agents, messages: [], routines: [], runs: [], steps: [], approvals: [], connections: [], events: [], profiles: [],
    modelSelections: [], sandboxes: [], teams: [], delegations: [], memories: [], triggers: [], channels: [], channelDeliveries: [],
    registry: [], goals: [], watches: [], attention: [], credentials: [], skills: [], slackConnections: [], digest: [], suiteRuns: [], inboxes: [], jobs: [],
    overview: { activeAgents: agents.length, enabledRoutines: 0, completedRuns: 0, pendingApprovals: 0, messagesToday: 0, approvalCheckedAtMs: 1000, nextApprovalExpiryMs: null },
    auth: { providers: [], incomplete: [], requireSignin: true },
    identity: { signedIn: { name: "Synthetic Owner", email: "owner@example.invalid", role: "owner" }, people: [], workspaces: [] },
    sandboxProvider: "unconfigured", modelConfigured: false, providers: {}, sandbox: { provider: "unconfigured", capabilities: {} }, toolNotes: {},
    evals: { tasks: [], results: [], suites: [], summary: {} }, research: { projects: [], sources: [], findings: [] },
    limits: { usage: [], todayCostUsd: 0, dailyModelCalls: 0, maxDelegations: 0 },
    scheduler: { headline: "on-open", worker: { state: "stopped" }, cron: { state: "disabled" }, now: date, intervalSeconds: 300 },
    queue: { paused: true, pending: 0, stalled: 0, longRunningRuns: [] },
    toolPolicy: { allowedHosts: 0, credentialKeyConfigured: false }, olderMessages: false,
  };
}
