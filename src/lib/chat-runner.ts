import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { agents, approvals, delegations, messages } from "@/db/schema";
import { completionMessage, completionText, estimateTokens, loadProfiles, receiveUnaryCompletion, requestCompletion, resolveForAgent, usageFromJson, type ModelMessage, type ProviderProfile } from "@/lib/model-gateway";
import { loadSearchProfile } from "@/lib/web-search";
import { READONLY_TOOL_IDS, runToolLoop, toolDefinitions, toolLoopMetadata, toolLoopTurnLimit, type ToolExecution } from "@/lib/tool-loop";
import { ORG_SYSTEM, buildPeerPrompt, decollide, extractJsonObject, extractRoster, fallbackRoster, isOrgIntent, isTeamIntent, mentionConsult, parseRouting, parseTurn, resolvePeer, routingPrompt, type Roster, type Routing } from "@/lib/orchestration";
import { allowsAction, normaliseCapabilities, planBlocks, resolveTools, tokenBudgetFor } from "@/lib/tools";
import { decollideOrg, normaliseOrg, orgTemplate, type Org } from "@/lib/org";
import { requestedOrgName, summonCeiling, inheritedSummonCeiling, denialBreaker, type ApprovalOutcome } from "@/lib/channel";
import { splitReasoning } from "@/lib/markdown";
import { sendPush } from "@/lib/push";
import { audit } from "@/lib/audit";
import { overQuota, recordUsage } from "@/lib/budget";
import { toolCalls } from "@/db/schema";
import { bindMcpTools, mcpCallTool, mcpDiscoverTools, mcpEndpointFromConfig, redactArguments, type McpTool, type McpToolBinding } from "@/lib/mcp";
import { advertisedSessionReads, modelSessionGrant, type ModelSessionGrant } from "@/lib/model-mcp-grant";
import { currentMcpSessionBinding } from "@/lib/mcp-seat-binding";
import { argumentsHash, decideToolCall, parseAllowlist, approvalExpiry } from "@/lib/policy";
import { MODEL_ACTION_APPROVAL_TARGET } from "@/lib/approval-hash-version";
import { workerEnabled, schedulerIntervalSeconds } from "@/lib/worker-config";
import { detectRoutineRequest } from "@/lib/routine-intent";
import { receiveChatCompletion } from "@/lib/chat-stream";
import { receiveUnaryHandoff } from "@/lib/handoff-reply";
import { attemptConsultation, consultationFailureMessages, consultationNotice, UNANSWERED_CONSULTATION_REQUEST, withConsultationFailure, type ConsultFailure } from "@/lib/consultation";
import { realApprovalDecisionHistory } from "@/lib/approval-query";
import { board } from "@/lib/board-payload";
import { chatMessages, failureReply, maxDelegations, MEMORY_SYSTEM, notifyChannels, peersOf, quotaReply, readAttachments, recentTurns, recallMemories, requestTimeoutMs, requireBudget, savedSkillsBlock, vaultAuthorization, vaultBinding, QuotaExceeded, streamTimeoutMs, type ChatAgent, type Peer, type Reply, type Turn } from "@/lib/board-core";

const LOCAL_REPLY: Reply = { content: "I can help organize this workspace, but live AI chat needs a configured model provider on the server. You can create agents and routines here now. I have not accessed any external tools or websites.", kind: "message", metadata: { provider: "local" } };

function routineProposal(content: string, schedule: string): Reply {
  const name = /inbox|email/i.test(content) ? "Inbox briefing" : /news|industry|research/i.test(content) ? "Research digest" : /week|priority/i.test(content) ? "Weekly check-in" : "New routine";
  // The confirm path already states the worker truth; the proposal must not contradict it.
  const workerNote = workerEnabled()
    ? `The always-on scheduler checks for due routines every ${schedulerIntervalSeconds()} seconds while this server is running.`
    : "The in-process scheduler is switched off on this server, so a routine fires only when an outside clock calls /api/cron or when you open the workspace.";
  return { content: `I can set that up as a routine. Review the schedule and confirm when you're ready. ${workerNote}`, kind: "routine_proposal", metadata: { name, description: content, schedule } };
}

const ROSTER_SYSTEM = `You design small teams of AI teammates for a workspace. Reply with ONLY a JSON object, no prose, shaped exactly like:
{"team":"<name>","agents":[{"name":"<first name>","role":"<speciality>","instructions":"<what it should do>"}]}
Give 2 to 4 agents, each with a distinct speciality that the others do not cover, names that are not already taken, and instructions written as duties. No markdown fences.`;

function teamProposalReply(roster: Roster): Reply {
  const names = roster.agents.map(a => a.name).join(", ");
  return {
    content: `I would put together ${roster.team}: ${names}. Nothing has been created yet — review the roster and confirm, and I will add them to your workspace.`,
    kind: "team_proposal",
    metadata: { team: roster.team, agents: roster.agents },
  };
}

function orgProposalReply(org: Org): Reply {
  const root = org.members.find(m => !m.reportsTo) ?? org.members[0];
  const levels = org.members.some(m => m.reportsTo && org.members.some(x => x.reportsTo === m.name)) ? 3 : org.members.some(m => m.reportsTo) ? 2 : 1;
  return {
    content: `${org.team} is drawn below: ${org.members.length} seats across ${levels} levels, all reporting up to ${root.name}. Nothing exists yet — the chart is a proposal, and every seat is created only when you confirm it.`,
    kind: "org_proposal",
    metadata: { team: org.team, brief: org.brief, agents: org.members },
  };
}

/** One model call to design the org; the reviewed template if the model will not produce valid JSON. */
async function proposeOrg(prompt: string, profile: ProviderProfile, workspaceId: string): Promise<Org | null> {
  // L-11: the name the human typed — quoted or spoken — is theirs, not the model's to invent.
  const requested = requestedOrgName(prompt);
  if (profile.configured) {
    try {
      const response = await requestCompletion({ profile, messages: [{ role: "system", content: ORG_SYSTEM }, { role: "user", content: prompt.slice(0, 1500) }], maxTokens: 1400, stream: false, timeoutMs: requestTimeoutMs() });
      const body = await response.json();
      const text = completionText(body);
      const counted = usageFromJson(body);
      await recordUsage(workspaceId, profile.name, counted?.input ?? estimateTokens(prompt), counted?.output ?? estimateTokens(text), Boolean(counted));
      const org = normaliseOrg(extractJsonObject(splitReasoning(text).rest) ?? {});
      if (org && org.members.length >= 2) return requested ? { ...org, team: requested } : org;
    } catch (error) {
      console.error("Org proposal failed", error instanceof Error ? error.message : "unknown error");
    }
  }
  return orgTemplate(requested ?? "", prompt.slice(0, 300));
}

/** One model call to design the roster; a deterministic family if no key or bad output. */
async function proposeRoster(prompt: string, profile: ProviderProfile, workspaceId: string): Promise<Roster | null> {
  const taken = (await db.select({ name: agents.name }).from(agents).where(and(eq(agents.workspaceId, workspaceId), isNull(agents.deletedAt)))).map(r => r.name);
  const takenNames = taken;
  if (profile.configured) {
    try {
      const response = await requestCompletion({ profile, messages: [{ role: "system", content: ROSTER_SYSTEM }, { role: "user", content: `Design a team for: ${prompt.slice(0, 1500)}
Names already in use, avoid them: ${takenNames.join(", ") || "none"}` }], maxTokens: 700, stream: false, timeoutMs: requestTimeoutMs() });
      const body = await response.json();
      const text = completionText(body);
      const counted = usageFromJson(body);
      await recordUsage(workspaceId, profile.name, counted?.input ?? estimateTokens(prompt), counted?.output ?? estimateTokens(text), Boolean(counted));
      const roster = extractRoster(splitReasoning(text).rest);
      if (roster) return roster;
    } catch (error) {
      console.error("Roster proposal failed", error instanceof Error ? error.message : "unknown error");
    }
  }
  return fallbackRoster(prompt);
}

/**
 * The decision that both reply paths share: propose a routine, stay honest in local mode,
 * respect the daily budget, or hand back the payload for a real vendor call.
 */
export async function planReply(workspaceId: string, agent: ChatAgent, history: Turn[]) {
  const last = history[history.length - 1];
  const prompt = last?.role === "user" ? last.content : "";
  // An organisation is checked before a flat team: the hierarchy is the part that would be lost.
  const capsForIntent = normaliseCapabilities(agent.capabilities);
  if (prompt && isOrgIntent(prompt) && resolveTools(capsForIntent, { hasTeam: true }).includes("build_org") && !planBlocks("build_org", capsForIntent.permissionMode)) {
    const wantedForOrg = resolveForAgent(agent.provider, loadProfiles());
    const takenForOrg = (await db.select({ name: agents.name }).from(agents).where(and(eq(agents.workspaceId, workspaceId), isNull(agents.deletedAt)))).map(r => r.name);
    const org = await proposeOrg(prompt, wantedForOrg, workspaceId);
    if (org) return { kind: "reply" as const, reply: orgProposalReply(decollideOrg(org, takenForOrg)) };
  }
  // Team intent is checked next: "build me a team that runs every monday" is about the team.
  if (prompt && isTeamIntent(prompt)) {
    const wanted = resolveForAgent(agent.provider, loadProfiles());
    const takenNames = (await db.select({ name: agents.name }).from(agents).where(and(eq(agents.workspaceId, workspaceId), isNull(agents.deletedAt)))).map(r => r.name);
    const roster = await proposeRoster(prompt, wanted, workspaceId);
    if (roster) return { kind: "reply" as const, reply: teamProposalReply(decollide(roster, takenNames)) };
    return { kind: "reply" as const, reply: { content: "I could not put a roster together for that just now, so nothing was created. Ask me again with the specialities you want, or add teammates yourself from the + button.", kind: "provider_error", metadata: { teamIntent: true } } };
  }
  const routine = detectRoutineRequest(prompt);
  if (routine?.kind === "proposal") return { kind: "reply" as const, reply: routineProposal(prompt, routine.schedule) };
  if (routine?.kind === "clarify") return { kind: "reply" as const, reply: { content: routine.message, kind: "message", metadata: { routineClarification: true } } };

  const profile = resolveForAgent(agent.provider, loadProfiles());
  if (profile.name === "local") return { kind: "reply" as const, reply: LOCAL_REPLY };
  // Selected but unusable: save the config notice, never a pretend reply, never a request.
  if (!profile.configured) {
    return { kind: "reply" as const, reply: { content: `${profile.label} is selected for this teammate but is not configured on this server. It needs its API key${profile.builtIn ? "" : ", base URL and model"}. No model call was made.`, kind: "provider_error", metadata: { provider: profile.name, unconfigured: true } } };
  }
  if (await overQuota(workspaceId, profile)) return { kind: "reply" as const, reply: quotaReply(profile) };

  const caps = normaliseCapabilities(agent.capabilities);
  const allPeers = await peersOf(workspaceId, agent);
  const granted = resolveTools(caps, { hasTeam: allPeers.length > 0 });
  // The seat's own turn ceiling is part of the plan, so every reply path honours it — a seat allowed
  // one turn has no summons, and the capabilities slider is not decoration.
  const ceiling = summonCeiling({ envMax: maxDelegations(), seatMaxTurns: caps.maxTurns });
  const consultPeers = ceiling > 0 && granted.includes("consult_teammate") ? allPeers.filter(p => allowsAction(caps, "consult_teammate", p.id)) : [];
  const handoffPeers = granted.includes("handoff") ? allPeers.filter(p => allowsAction(caps, "handoff", p.id)) : [];
  const allowed = {
    consult: consultPeers.length > 0,
    handoff: handoffPeers.length > 0,
    approval: granted.includes("request_approval") && !planBlocks("request_approval", caps.permissionMode),
    build: granted.includes("build_org") && !planBlocks("build_org", caps.permissionMode),
  };
  // What the org already recorded about this, scoped to the actor's own team.
  const memory = await recallMemories(workspaceId, agent.teamId, prompt);
  // Spec 42 — the newest user turn's attachments: text files ride inline; images become content
  // parts only when the operator declared the model vision-capable, otherwise the refusal is said
  // in text the model can repeat to the person.
  const lastUser = [...history].reverse().find(m => m.role === "user");
  const att = lastUser ? await readAttachments(workspaceId, (lastUser as { attachments?: { id: string; name: string; mime: string; size: number }[] | null }).attachments ?? null, profile.vision === true) : { textSuffix: "", images: [], refused: [] };
  const attachmentNote = att.refused.length ? `\n\n(Some attachments were not used: ${att.refused.join("; ")}.)` : "";
  const askedNow = history[history.length - 1]?.content ?? "";
  const askedWithFiles = askedNow + att.textSuffix + attachmentNote;
  const chat = chatMessages(agent, history.map((m, i) => i === history.length - 1 && m.role === "user" ? { ...m, content: askedWithFiles } : m), profile, consultPeers, undefined, memory.block || undefined, caps.toolLoop, await savedSkillsBlock(workspaceId, agent), att.images);
  // The tool loop is opt-in and read-only. Search is offered only when the operator configured a
  // provider and this seat already holds web_fetch; the model never gets a shell from this path.
  const searchProfile = loadSearchProfile();
  const toolIds = caps.toolLoop ? [
    ...granted.filter(id => (READONLY_TOOL_IDS as readonly string[]).includes(id)),
    ...(searchProfile.configured && granted.includes("web_fetch") ? ["web_search"] : []),
  ] : [];
  // Spec 31c — the seat's http MCP servers contribute their discovered tools to the loop. Only
  // READ-classified tools will execute (the executor re-decides every call through the policy
  // gateway and audits it); a write or external reach returns the rule as the tool's output.
  const modelSessions = new Map<string, ModelSessionGrant>();
  const mcpTools = caps.toolLoop && caps.mcpServers.some(s => s.transport === "http" && s.url)
    ? await discoverMcpReadTools(workspaceId, agent, modelSessions)
    : new Map<string, McpToolBinding>();
  const tools = toolDefinitions(toolIds, searchProfile.configured, [...mcpTools.values()]);
  return { kind: "model" as const, profile, chat, caps, ceiling, allowed, consultPeers, handoffPeers, memory: memory.provenance, inputTokens: estimateTokens(chat.map(m => m.content ?? "").join("")), toolLoop: caps.toolLoop, toolIds, tools, searchProfile, mcpTools, modelSessions };
}

/** Stream a provider reply straight to the client, returning the text and why it ended. */
/**
 * Ask the cheap routing pass what to do. `allowed` carries only the actions the agent is
 * actually granted, so removing a capability in the UI removes the option from the model
 * rather than asking the model politely to ignore a tool it still has.
 */
export async function routeDecision(question: string, peers: Peer[], profile: ProviderProfile, workspaceId: string, allowed: { consult: boolean; handoff: boolean; approval: boolean; build: boolean }, signal?: AbortSignal, handoffPeers: Peer[] = [], beforeRequest?: () => Promise<void>): Promise<Routing> {
  if (!allowed.consult && !allowed.handoff && !allowed.approval && !allowed.build) return { action: "none" };
  try { await requireBudget(workspaceId, profile); } catch (error) {
    console.error("Routing pass failed", error instanceof Error ? error.message : "unknown error");
    return { action: "none" };
  }
  // A caller's durable stop check is not a provider error or a reason to fall through to a reply.
  await beforeRequest?.();
  try {
    const response = await requestCompletion({
      profile,
      messages: [{ role: "system", content: "You are a router. Reply with only the JSON object requested. No prose, no explanation." }, { role: "user", content: routingPrompt(question, peers, allowed, handoffPeers) }],
      maxTokens: 1600,
      stream: false,
      timeoutMs: requestTimeoutMs(),
      signal,
    });
    const body = await response.json();
    const text = completionText(body);
    // The router is a real vendor call, so it is counted like one. Left uncounted it would quietly
    // spend the daily budget the brief is supposed to respect.
    const counted = usageFromJson(body);
    await recordUsage(workspaceId, profile.name, counted?.input ?? estimateTokens(question), counted?.output ?? estimateTokens(text), Boolean(counted));
    return parseRouting(text);
  } catch (error) {
    // A failed router must not cost the user their answer: fall through to a direct reply.
    console.error("Routing pass failed", error instanceof Error ? error.message : "unknown error");
    return { action: "none" };
  }
}

/**
 * One hop of a chain. The peer answers with its own role and provider, is counted, and — if the
 * budget allows and its own seat grants it — may pull in someone below or beside it first. That
 * recursion is what turns a panel of assistants into an organisation: work goes down, answers
 * come back up, and every hop in between is a row in `delegations`.
 */
export async function consultPeer(
  workspaceId: string,
  asker: { id: string; name: string },
  peer: Peer,
  question: string,
  chain: { depth: number; ceiling: number; visited: string[]; send: (payload: Record<string, unknown>) => void; signal?: AbortSignal; beforeRequest?: () => Promise<void> },
): Promise<string> {
  const profile = resolveForAgent(peer.provider, loadProfiles());
  if (!profile.configured) throw new Error(`${peer.name} uses ${profile.label}, which has no key on this server`);
  const caps = normaliseCapabilities(peer.capabilities);
  let gathered = "";
  // The originating seat's limit is a ceiling across this entire chain, not a new allowance
  // for each peer. A receiving seat can narrow it further, never widen it.
  const ceiling = inheritedSummonCeiling({ inherited: chain.ceiling, envMax: maxDelegations(), seatMaxTurns: caps.maxTurns });
  if (chain.depth < ceiling && resolveTools(caps, { hasTeam: true }).includes("consult_teammate") && !planBlocks("consult_teammate", caps.permissionMode)) {
    const below = (await peersOf(workspaceId, { id: peer.id, teamId: peer.teamId ?? null }))
      .filter(p => !chain.visited.includes(p.id) && allowsAction(caps, "consult_teammate", p.id));
    if (below.length) {
      let decision = await routeDecision(question, below, profile, workspaceId, { consult: true, handoff: false, approval: false, build: false }, chain.signal, [], chain.beforeRequest);
      if (decision.action === "none") {
        const named = mentionConsult(question, below, peer.id);
        if (named) decision = { action: "consult", agent: named.agent, question: named.question };
      }
      const sub = decision.action === "consult" && decision.question ? resolvePeer(decision.agent ?? "", below, peer.id) : null;
      if (sub && decision.question) {
        chain.send({ type: "consult", from: peer.name, to: sub.name, role: sub.role, question: decision.question });
        const subAnswer = await consultPeer(workspaceId, { id: peer.id, name: peer.name }, sub, decision.question, { depth: chain.depth + 1, ceiling, visited: [...chain.visited, sub.id], send: chain.send, signal: chain.signal, beforeRequest: chain.beforeRequest });
        gathered = `${String.fromCharCode(10)}${String.fromCharCode(10)}${sub.name} (${sub.role}) was asked "${decision.question}" and answered: ${subAnswer}. Weigh that against your own seat and disagree if it is wrong.`;
        await db.insert(delegations).values({ workspaceId, fromAgentId: peer.id, toAgentId: sub.id, question: decision.question, answer: subAnswer, model: profile.model, inputTokens: estimateTokens(question), outputTokens: estimateTokens(subAnswer) });
      }
    }
  }
  await requireBudget(workspaceId, profile);
  await chain.beforeRequest?.();
  const prompt = buildPeerPrompt({ name: peer.name, role: peer.role, instructions: peer.instructions }, question, asker.name) + gathered;
  const result = await receiveUnaryCompletion({
    request: () => requestCompletion({ profile, messages: [{ role: "system", content: prompt }], maxTokens: 700, stream: false, timeoutMs: requestTimeoutMs(), signal: chain.signal }),
    inputTokens: estimateTokens(prompt),
    recordUsage: (input, output, exact) => recordUsage(workspaceId, profile.name, input, output, exact),
  });
  if (result.status === "failed") throw new Error("The teammate did not return a usable answer.");
  return result.text;
}

/** The peer's answer arrives as context the asking agent must weigh, not text to copy. */
export function integrateMessages(chat: ModelMessage[], peer: Peer, question: string, answer: string) {
  const NL = String.fromCharCode(10);
  return [
    ...chat,
    { role: "user", content: `You asked ${peer.name} (${peer.role}): ${question}${NL}${peer.name} answered: ${answer}${NL}${NL}Now answer the user yourself, weighing what ${peer.name} contributed. Do not paste their reply wholesale, and do not claim any action neither of you performed.` },
  ];
}

/**
 * Raise an action for the human — or hold, when they have already said no enough times.
 * Both reply paths use this, so a seat cannot ask around the breaker by which client asked it.
 */
export async function approvalReply(workspaceId: string, agent: ChatAgent, title: string, detail: string): Promise<Reply> {
  const history = realApprovalDecisionHistory(workspaceId, agent.id);
  const decided = await db.select({ status: approvals.status, consumedAt: approvals.consumedAt }).from(approvals)
    .where(history.filter).orderBy(...history.order).limit(50);
  const breaker = denialBreaker(decided.map(r => r.status as ApprovalOutcome));
  if (breaker.tripped) {
    // Legacy terminal rows still count toward the refusal limit, but have no known chronology.
    const chronologyUnknown = decided.some(r => r.consumedAt === null);
    const reason = chronologyUnknown
      ? "the recorded refusal history reached its limit (some decisions have no recorded decision time)"
      : breaker.reason ?? "denial breaker";
    await audit(workspaceId, agent.id, "approval.withheld", `${title}: ${reason}`);
    return { content: `I stopped short of asking again: ${reason}, so I have not raised “${title}”. Nothing was done and nothing is waiting on you. Ask me directly when you want me to propose something.`, kind: "approval_withheld", metadata: { consecutive: breaker.consecutive, denials: breaker.denials, considered: breaker.considered, title, ...(chronologyUnknown ? { chronologyUnknown: true } : {}) } };
  }
  // Spec 40 — the approval is a token: bound to exactly this ask, expiring so a stale card never
  // decides. The verdict rules live in policy.ts and are tested there; this is the binding.
  const [approval] = await db.insert(approvals).values({ workspaceId, agentId: agent.id, title, detail, risk: "WRITE", argumentsHash: argumentsHash({ title, detail }), target: MODEL_ACTION_APPROVAL_TARGET, expiresAt: approvalExpiry(new Date(), false) }).returning();
  await audit(workspaceId, agent.id, "approval.requested", title);
  void notifyChannels(workspaceId, agent.teamId, { kind: "approval", title, status: "PENDING", summary: detail, agentName: agent.name, approvalId: approval.id });
  // Spec 56 — the phone is the other half of the approval surface: a pending decision pushes to
  // every subscribed browser in the workspace. Public surface only: title + a sentence.
  void sendPush(workspaceId, { title: `Approval needed: ${title}`, body: detail.slice(0, 140), url: "/" });
  return { content: `I stopped and raised this for you to decide: ${title}. Nothing was done, and I will not act on it until you approve it.`, kind: "approval_request", metadata: { approvalId: approval.id, title, detail } };
}

export type ModelPlan = Extract<Awaited<ReturnType<typeof planReply>>, { kind: "model" }>;

/**
 * The opt-in read-only tool loop. The model can call the seat's granted local tools, web_fetch and
 * web_search (when configured); it cannot call a shell. Each model turn is counted; each tool call is
 * audited. The final answer is returned to the caller, which streams it as one delta.
 */
/**
 * Spec 31c — discover a request-local roster. Wire names may not be valid provider function
 * names, and duplicate configured server names do not select an endpoint by list order.
 */
async function discoverMcpReadTools(workspaceId: string, agent: ChatAgent, modelSessions: Map<string, ModelSessionGrant>): Promise<Map<string, McpToolBinding>> {
  const caps = normaliseCapabilities(agent.capabilities);
  const eligible = caps.mcpServers.filter(s => s.transport === "http" && s.url);
  const httpServers = eligible.slice(0, 3).filter(s => eligible.filter(other => other.name === s.name).length === 1);
  const all: { serverName: string; toolName: string; description: string }[] = [];
  for (const server of httpServers) {
    const endpoint = mcpEndpointFromConfig(server, {});
    if (!endpoint || (endpoint.ephemeralSession && !server.modelSession)) continue;
    try {
      const credential = await vaultBinding(workspaceId, server.credential);
      const authorization = credential?.authorization;
      let tools: McpTool[];
      if (endpoint.ephemeralSession) {
        const grant = modelSessionGrant(endpoint, authorization, { workspaceId, seatId: agent.id,
          grantIsCurrent: () => currentMcpSessionBinding({ workspaceId, seatId: agent.id, serverName: server.name,
            url: endpoint.url, credential: server.credential, credentialId: credential?.id, authorization, permissionMode: caps.permissionMode, requireToolLoop: true }) });
        const discovery = await grant.open({ workspaceId, seatId: agent.id });
        try { tools = advertisedSessionReads(discovery.tools); } finally { await discovery.close(); }
        modelSessions.set(server.name, grant);
      } else tools = await mcpDiscoverTools(endpoint, authorization);
      all.push(...tools.map(t => ({ serverName: server.name, toolName: t.name, description: t.description })));
    } catch {
      // An unreachable server contributes nothing; the executor names it honestly if called.
    }
  }
  return bindMcpTools(all);
}

/**
 * Spec 31c — the loop's MCP executor. Discovery already classified every tool; the policy gateway
 * re-decides every call and the decision is a tool_calls row either way. Only READ-classified tools
 * may execute inside a reply loop: a write or external reach returns the rule as the tool's output
 * (the model can weigh it; the loop cannot approve it — that is what the Tools surface is for).
 */
function mcpLoopExecutor(workspaceId: string, agent: ChatAgent, permissionMode: string, modelSessions: ReadonlyMap<string, ModelSessionGrant>) {
  return async (binding: McpToolBinding, args: Record<string, unknown>): Promise<ToolExecution> => {
    const { displayName: name, serverName, toolName } = binding;
    const matches = normaliseCapabilities(agent.capabilities).mcpServers.filter(s => s.name === serverName && s.transport === "http" && s.url);
    const server = matches.length === 1 ? matches[0] : undefined;
    if (!server) return { ok: false, output: `MCP server "${serverName}" is not configured on this seat with an http endpoint.` };
    const endpoint = mcpEndpointFromConfig(server, {});
    if (!endpoint) return { ok: false, output: `MCP server "${serverName}" has no usable http endpoint.` };
    const grant = modelSessions.get(serverName);
    if (endpoint.ephemeralSession && !grant) return { ok: false, output: "No model session grant for this reply." };
    let authorization: string | undefined;
    try { if (!grant) authorization = await vaultAuthorization(workspaceId, server.credential); } catch (error) {
      return { ok: false, output: `The credential could not be opened: ${error instanceof Error ? error.message : "unknown"}` };
    }
    let invocation: Awaited<ReturnType<ModelSessionGrant["open"]>> | undefined;
    let tools: McpTool[];
    try {
      invocation = await grant?.open({ workspaceId, seatId: agent.id });
      tools = invocation ? invocation.tools : await mcpDiscoverTools(endpoint, authorization);
    } catch (error) {
      return { ok: false, output: `MCP server "${serverName}" is unreachable: ${error instanceof Error ? error.message : "unknown"}` };
    }
    try {
      const discovered = tools.filter(t => t.name === toolName);
      const tool = discovered.length === 1 ? discovered[0] : undefined;
      if (!tool) return { ok: false, output: `The server exposes no unique tool named ${toolName}; discovery refused to guess.` };
      const decision = decideToolCall({ tool: name, risk: tool.risk, granted: true, permissionMode, unattended: false, allowedHosts: parseAllowlist(process.env.TOOL_ALLOWED_HOSTS), preApproved: false }, {});
      const [callRow] = await db.insert(toolCalls).values({ workspaceId, agentId: agent.id, tool: name, risk: tool.risk, decision: decision.decision, rule: decision.rule, argsDigest: argumentsHash(args), args: redactArguments(args) }).returning({ id: toolCalls.id });
      if (decision.decision !== "allow") {
        await db.update(toolCalls).set({ status: decision.decision === "approval" ? "APPROVAL_REQUIRED" : "REFUSED" }).where(eq(toolCalls.id, callRow.id));
        return { ok: false, output: `The policy gateway refused "${toolName}" (${tool.risk}): ${decision.rule}. A person can run it from Tools › MCP servers; a reply loop cannot approve a write.` };
      }
      const started = Date.now();
      try {
        const text = grant && invocation ? await grant.call(invocation, toolName, args, { workspaceId, seatId: agent.id }) : await mcpCallTool(endpoint, toolName, args, authorization);
        await db.update(toolCalls).set({ status: "COMPLETED", output: text.slice(0, 4000), durationMs: Date.now() - started }).where(eq(toolCalls.id, callRow.id));
        return { ok: true, output: text.slice(0, 4000) };
      } catch (error) {
        const why = error instanceof Error ? error.message.slice(0, 400) : "unknown";
        await db.update(toolCalls).set({ status: "FAILED", error: why, durationMs: Date.now() - started }).where(eq(toolCalls.id, callRow.id));
        return { ok: false, output: `The MCP tool call failed: ${why}` };
      }
    } finally { await invocation?.close(); }
  };
}

async function runAgentToolLoop(workspaceId: string, agent: ChatAgent, plan: ModelPlan, messages: ModelMessage[], send: (payload: Record<string, unknown>) => void, control: { signal?: AbortSignal; shouldStop?: () => boolean } = {}) {
  let inputTokens = 0, outputTokens = 0, countedAny = false;
  const result = await runToolLoop({
    messages,
    tools: plan.tools,
    allowed: plan.toolIds,
    deps: { searchProfile: plan.searchProfile, mcpBindings: plan.mcpTools, mcpExecutor: plan.mcpTools.size ? mcpLoopExecutor(workspaceId, agent, plan.caps.permissionMode, plan.modelSessions) : undefined },
    maxSteps: toolLoopTurnLimit(plan.caps.maxTurns),
    shouldStop: control.shouldStop,
    classifyCompletionFailure: error => error instanceof QuotaExceeded ? "budget" : "completion",
    onEvent: event => send({ type: "tool", name: event.name, status: event.status, ...(event.detail ? { detail: event.detail } : {}) }),
    audit: detail => { void audit(workspaceId, agent.id, "tool.called", detail); },
    complete: async (turnMessages, tools) => {
      await requireBudget(workspaceId, plan.profile);
      const response = await requestCompletion({ profile: plan.profile, messages: turnMessages, maxTokens: tokenBudgetFor(plan.caps), stream: false, timeoutMs: requestTimeoutMs(), tools, signal: control.signal });
      const body = await response.json();
      const message = completionMessage(body);
      const counted = usageFromJson(body);
      const inTokens = counted?.input ?? estimateTokens(turnMessages.map(m => m.content ?? "").join(""));
      const outTokens = counted?.output ?? estimateTokens(message.content);
      await recordUsage(workspaceId, plan.profile.name, inTokens, outTokens, Boolean(counted));
      if (counted) countedAny = true;
      inputTokens += inTokens;
      outputTokens += outTokens;
      return { content: message.content, toolCalls: message.toolCalls };
    },
  });
  return { ...result, usage: { input: inputTokens, output: outputTokens, counted: countedAny } };
}

/**
 * Spec 48 — the memory capture loop. After a stored reply, one bounded distiller pass over the
 * turn pair proposes org memories for review: candidates land as a proposal row in the seat's own
 * thread, and nothing is written to the org's memory until a person saves it. Gated by the seat's
 * captureMemory capability and the org existing; budget-checked like any other call; a failure is
 * logged, never surfaced as a broken chat.
 */
async function maybeProposeMemories(workspaceId: string, agent: ChatAgent, asked: string, replyContent: string): Promise<void> {
  try {
    const caps = normaliseCapabilities(agent.capabilities);
    if (!caps.captureMemory || !agent.teamId) return;
    if (!asked.trim() || replyContent.trim().length < 40) return;
    const profile = resolveForAgent(agent.provider, loadProfiles());
    if (!profile.configured || profile.name === "local") return;
    await requireBudget(workspaceId, profile);
    const response = await requestCompletion({ profile, messages: [
      { role: "system", content: MEMORY_SYSTEM },
      { role: "user", content: `The person asked: ${asked.slice(0, 2000)}\n\nThe seat answered: ${replyContent.slice(0, 2000)}` },
    ], maxTokens: 300, stream: false, timeoutMs: requestTimeoutMs() });
    const body = await response.json();
    const counted = usageFromJson(body);
    await recordUsage(workspaceId, profile.name, counted?.input ?? 200, counted?.output ?? estimateTokens(completionText(body)), Boolean(counted));
    const raw = completionText(body);
    const parsed = extractJsonObject(raw) as { memories?: unknown } | null;
    const candidates = Array.isArray(parsed?.memories) ? parsed.memories
      .map((m) => m as { kind?: unknown; text?: unknown })
      .filter(m => typeof m?.text === "string" && m.text.trim().length >= 3)
      .slice(0, 3)
      .map(m => ({ kind: (["note", "decision", "glossary"].includes(String(m.kind)) ? String(m.kind) : "note") as "note" | "decision" | "glossary", text: String(m.text).slice(0, 240) })) : [];
    if (!candidates.length) return;
    await db.insert(messages).values({ workspaceId, agentId: agent.id, role: "assistant", kind: "memory_proposal", content: candidates[0].text, metadata: { memoryProposal: true, proposals: candidates, asked: asked.slice(0, 200) } });
    await audit(workspaceId, agent.id, "memory.proposed", `${candidates.length} candidate(s) from a conversation`);
  } catch (error) {
    console.error("memory proposal failed", error instanceof Error ? error.message : "unknown");
  }
}

/** Unary reply: used when a client asks for a plain JSON response (stream === false). */
export async function buildReply(workspaceId: string, agent: ChatAgent, history: Turn[]): Promise<Reply> {
  const plan = await planReply(workspaceId, agent, history);
  if (plan.kind === "reply") return plan.reply;
  let consultFailure: ConsultFailure | null = null;
  try {
    const asked = history[history.length - 1]?.content ?? "";
    let decision = await routeDecision(asked, plan.consultPeers, plan.profile, workspaceId, plan.allowed, undefined, plan.handoffPeers);
    if (decision.action === "none" && plan.allowed.consult) {
      const named = mentionConsult(asked, plan.consultPeers, agent.id);
      if (named) decision = { action: "consult", agent: named.agent, question: named.question };
    }
    // The unary path must reach the same decisions the streaming path can, or the same message
    // behaves differently depending on which client asked.
    if (decision.action === "build" && plan.allowed.build && decision.org) {
      const org = { ...decision.org, team: requestedOrgName(asked) ?? decision.org.team };
      return { content: `I sketched ${org.team} for you: ${org.agents.length} seats with reporting lines. Nothing exists until you confirm the chart below.`, kind: "org_proposal", metadata: { team: org.team, brief: org.brief, agents: org.agents } };
    }
    if (decision.action === "approval" && plan.allowed.approval) {
      return approvalReply(workspaceId, agent, decision.title ?? "Action needs your approval", decision.detail ?? `${agent.name} did not describe what it wanted to do.`);
    }
    // A non-stream turn honours the same existing allowlist as a streamed handoff. Only the
    // explicitly eligible target's plain model reply runs; no target tools or recursive handoff.
    if (decision.action === "handoff" && plan.allowed.handoff) {
      const target = resolvePeer(decision.agent ?? "", plan.handoffPeers, agent.id);
      if (target) {
        const reason = decision.reason ?? "the asker judged it their call";
        const targetProfile = resolveForAgent(target.provider, loadProfiles());
        const metadata = { provider: targetProfile.name, model: targetProfile.model, authoredBy: target.id, authoredByName: target.name, handoffFrom: agent.name, reason };
        if (!targetProfile.configured) return {
          content: agent.name + " handed this to " + target.name + ", but " + targetProfile.label + " is not configured on this server, so no answer was produced.",
          kind: "message", metadata: { ...metadata, unconfigured: true },
        };
        await requireBudget(workspaceId, targetProfile);
        const handoffChat = [
          { role: "system", content: agent.name + " handed this turn to you. Their reason: " + reason },
          ...chatMessages(target, history, targetProfile, [], undefined, undefined, false, await savedSkillsBlock(workspaceId, target)),
        ];
        return await receiveUnaryHandoff({
          request: () => requestCompletion({ profile: targetProfile, messages: handoffChat, maxTokens: tokenBudgetFor(normaliseCapabilities(target.capabilities)), stream: false, timeoutMs: requestTimeoutMs() }),
          inputTokens: estimateTokens(handoffChat.map(m => m.content).join("")),
          metadata,
          recordUsage: (input, output, exact) => recordUsage(workspaceId, targetProfile.name, input, output, exact),
        });
      }
    }
    const peer = decision.action === "consult" ? resolvePeer(decision.agent ?? "", plan.consultPeers, agent.id) : null;
    let chat: ModelMessage[] = plan.chat;
    let hop: { peer: Peer; question: string; answer: string } | null = null;
    if (peer && decision.action === "consult" && decision.question) {
      const question = decision.question;
      const consultation = await attemptConsultation({
        name: peer.name, question,
        request: () => consultPeer(workspaceId, agent, peer, question, { depth: 1, ceiling: plan.ceiling, visited: [agent.id, peer.id], send: () => {} }),
      });
      if (consultation.status === "answered") {
        hop = { peer, question, answer: consultation.answer };
        chat = integrateMessages(plan.chat, peer, hop.question, hop.answer);
      } else if (consultation.status === "unavailable") {
        consultFailure = consultation.failure;
        chat = consultationFailureMessages(plan.chat, consultFailure);
      }
    }
    if (plan.toolLoop && plan.tools.length) {
      const result = await runAgentToolLoop(workspaceId, agent, plan, chat, () => {});
      return withConsultationFailure({ content: result.content, kind: "message", metadata: toolLoopMetadata(result, plan.profile, hop, plan.memory) }, consultFailure);
    }
    await requireBudget(workspaceId, plan.profile);
    const response = await requestCompletion({ profile: plan.profile, messages: chat, maxTokens: tokenBudgetFor(plan.caps), stream: false, timeoutMs: requestTimeoutMs() });
    const replyBody = await response.json();
    const rawContent = completionText(replyBody);
    const counted = usageFromJson(replyBody);
    await recordUsage(workspaceId, plan.profile.name, counted?.input ?? estimateTokens(chat.map(m => m.content).join("")), counted?.output ?? estimateTokens(rawContent), Boolean(counted));
    const stripped = parseTurn(rawContent);
    if (consultFailure && stripped.consult && !stripped.text.trim()) {
      return withConsultationFailure({ content: UNANSWERED_CONSULTATION_REQUEST, kind: "provider_error", metadata: { provider: plan.profile.name, model: plan.profile.model } }, consultFailure);
    }
    const content = stripped.text || (stripped.consult ? `I asked ${stripped.consult.agent}: ${stripped.consult.question}` : rawContent);
    return withConsultationFailure({ content, kind: "message", metadata: { provider: plan.profile.name, model: plan.profile.model, ...(hop ? { consulted: [{ name: hop.peer.name, question: hop.question }] } : {}), ...(plan.memory.count ? { memory: plan.memory } : {}) } }, consultFailure);
  } catch (error) {
    if (error instanceof QuotaExceeded) return withConsultationFailure(quotaReply(error.profile), consultFailure);
    return withConsultationFailure(failureReply(plan.profile, error), consultFailure);
  }
}

/**
 * Streams vendor deltas to the browser and persists exactly one assistant row: the finished
 * reply, a partial reply flagged `incomplete`, or the failure notice. A stream that already
 * began is never retried — replaying it would duplicate text the user has watched arrive.
 */
export function streamReply(workspaceId: string, agent: ChatAgent, agentId: string, clientSignal?: AbortSignal) {
  const encoder = new TextEncoder();
  let closed = false;
  // The reader's Stop aborts this, so a model call already in flight stops spending tokens rather
  // than completing into a stream nobody is reading. Two sources: the request itself (a client that
  // disconnects) and the stream's cancel().
  const stop = new AbortController();
  const leave = () => { closed = true; stop.abort(); };
  if (clientSignal) {
    if (clientSignal.aborted) leave();
    else clientSignal.addEventListener("abort", leave, { once: true });
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (payload: Record<string, unknown>) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)); } catch { leave(); }
      };

      void (async () => {
        let profile: ProviderProfile | null = null;
        let consultFailure: ConsultFailure | null = null;
        try {
          const history = await recentTurns(workspaceId, agentId);
          const plan = await planReply(workspaceId, agent, history);
          if (plan.kind === "reply") {
            await db.insert(messages).values({ workspaceId, agentId, role: "assistant", ...plan.reply });
            send({ type: "reply", reply: plan.reply });
            if (plan.reply.kind !== "routine_proposal" && !("routineClarification" in plan.reply.metadata)) await maybeProposeMemories(workspaceId, agent, history[history.length - 1]?.content ?? "", plan.reply.content);
            return;
          }

          profile = plan.profile;
          send({ type: "start", provider: profile.name, label: profile.label, model: profile.model });
          // A handoff is billed to whoever actually answered, not to the agent that was addressed.
          const persist = async (reply: Reply, chargedTo: string = profile!.name, counted?: { input: number; output: number } | null, record = true) => {
            const presented = withConsultationFailure(reply, consultFailure);
            const [row] = await db.insert(messages).values({ workspaceId, agentId, role: "assistant", ...presented }).returning();
            if (record) await recordUsage(workspaceId, chargedTo, counted?.input ?? plan.inputTokens, counted?.output ?? estimateTokens(reply.content), Boolean(counted));
            send({ type: "reply", reply: presented });
            if ((reply.kind === "message" || !reply.kind) && !reply.metadata.incomplete && !reply.metadata.unconfigured) await maybeProposeMemories(workspaceId, agent, asked, reply.content);
            return row;
          };
          // A tool-loop reply exists only when the loop finishes, so a reader who leaves gets no
          // answer — and the record says the stop happened rather than looking like a lost message.
          const noteStopped = () => audit(workspaceId, agent.id, "chat.stopped", "Stopped by the reader before the tool loop finished; no answer was stored.");

          // Route first, answer second: whatever the agent is granted decides what can happen.
          const asked = history[history.length - 1]?.content ?? "";
          let decision = await routeDecision(asked, plan.consultPeers, profile, workspaceId, plan.allowed, stop.signal, plan.handoffPeers);
          // A reasoning router can spend its whole budget thinking and emit no JSON. Naming one
          // teammate in the message is unambiguous, so that route does not depend on the model.
          if (decision.action === "none" && plan.allowed.consult) {
            const named = mentionConsult(asked, plan.consultPeers, agent.id);
            if (named) decision = { action: "consult", agent: named.agent, question: named.question };
          }

          if (decision.action === "build" && plan.allowed.build && decision.org) {
            // L-11 again: the name the asker typed is theirs, whatever the model called it.
            const org = { ...decision.org, team: requestedOrgName(asked) ?? decision.org.team };
            await persist({ content: `I sketched ${org.team} for you: ${org.agents.length} seats with reporting lines. Nothing exists until you confirm the chart below.`, kind: "org_proposal", metadata: { team: org.team, brief: org.brief, agents: org.agents } }, profile.name, null, false);
            await audit(workspaceId, agent.id, "org.proposed", org.team);
            return;
          }

          if (decision.action === "approval" && plan.allowed.approval) {
            const reply = await approvalReply(workspaceId, agent, decision.title ?? "Action needs your approval", decision.detail ?? `${agent.name} did not describe what it wanted to do.`);
            // The routing completion was already recorded; saving its proposal is not a model call.
            await persist(reply, profile.name, null, false);
            return;
          }

          if (decision.action === "handoff" && plan.allowed.handoff) {
            const target = resolvePeer(decision.agent ?? "", plan.handoffPeers, agent.id);
            if (target) {
              const reason = decision.reason ?? "the asker judged it their call";
              send({ type: "handoff", from: agent.name, to: target.name, reason });
              const targetProfile = resolveForAgent(target.provider, loadProfiles());
              const handoffChat = [
                { role: "system", content: `${agent.name} handed this turn to you. Their reason: ${reason}` },
                ...chatMessages(target, history, targetProfile, [], undefined, undefined, false, await savedSkillsBlock(workspaceId, target)),
              ];
              const handoffMetadata = { provider: targetProfile.name, model: targetProfile.model, authoredBy: target.id, authoredByName: target.name, handoffFrom: agent.name, reason };
              let answer = "", finish = "";
              if (targetProfile.configured) {
                if (await overQuota(workspaceId, targetProfile)) {
                  await persist(quotaReply(targetProfile), targetProfile.name, null, false);
                  return;
                }
                const received = await receiveChatCompletion({
                  request: () => requestCompletion({ profile: targetProfile, messages: handoffChat, maxTokens: tokenBudgetFor(normaliseCapabilities(target.capabilities)), stream: true, timeoutMs: streamTimeoutMs(), signal: stop.signal }),
                  onText: text => send({ type: "delta", text }),
                  stopped: () => closed,
                  inputTokens: estimateTokens(handoffChat.map(m => m.content).join("")),
                  metadata: handoffMetadata,
                  recordUsage: (input, output, exact) => recordUsage(workspaceId, targetProfile.name, input, output, exact),
                  persistInterrupted: reply => persist(reply, targetProfile.name, null, false),
                  noteStopped: () => audit(workspaceId, agent.id, "chat.stopped", "Stopped during a handoff to " + target.name + " before any reply text arrived; no answer was stored."),
                });
                if (!received) return;
                answer = received.text; finish = received.finish;
              }
              // "Not configured" is true only when the target really has no key. An empty or stopped
              // reply is a different event and is named as one, never blamed on the wrong cause.
              const text = targetProfile.configured
                ? answer.trim() || `${target.name} received the handoff, but ${targetProfile.label} returned no text. Nothing further was sent.`
                : `${agent.name} handed this to ${target.name}, but ${targetProfile.label} is not configured on this server, so no answer was produced.`;
              const row = await persist({ content: text, kind: targetProfile.configured && !answer.trim() ? "provider_error" : "message", metadata: { ...handoffMetadata, ...(targetProfile.configured ? {} : { unconfigured: true }), ...(finish === "length" ? { incomplete: true, truncated: true } : {}) } }, targetProfile.name, null, false);
              await db.insert(delegations).values({ workspaceId, messageId: row.id, fromAgentId: agent.id, toAgentId: target.id, mode: "handoff", question: asked.slice(0, 2000), answer: answer.trim(), model: targetProfile.model, inputTokens: estimateTokens(asked), outputTokens: estimateTokens(answer) });
              return;
            }
          }

          const peer = decision.action === "consult" ? resolvePeer(decision.agent ?? "", plan.consultPeers, agent.id) : null;
          let hop: { peer: Peer; question: string; answer: string } | null = null;
          if (peer && decision.action === "consult" && decision.question) {
            send({ type: "consult", from: agent.name, to: peer.name, role: peer.role, question: decision.question });
            const question = decision.question;
            const consultation = await attemptConsultation({
              name: peer.name, question,
              request: () => consultPeer(workspaceId, agent, peer, question, { depth: 1, ceiling: plan.ceiling, visited: [agent.id, peer.id], send: () => {}, signal: stop.signal }),
              stopped: () => closed,
            });
            if (consultation.status === "stopped") {
              await audit(workspaceId, agent.id, "chat.stopped", "Stopped during consultation; no lead reply was started.");
              return;
            }
            if (consultation.status === "answered") hop = { peer, question, answer: consultation.answer };
            else consultFailure = consultation.failure;
          }

          const finalMessages = hop ? integrateMessages(plan.chat, hop.peer, hop.question, hop.answer) : consultationFailureMessages(plan.chat, consultFailure);
          if (plan.toolLoop && plan.tools.length) {
            try {
              const result = await runAgentToolLoop(workspaceId, agent, plan, finalMessages, send, { signal: stop.signal, shouldStop: () => closed });
              if (result.stopped || closed) {
                await noteStopped();
                return;
              }
              if (!result.content.trim()) throw new Error("The tool loop returned no text.");
              const reply = { content: result.content, kind: "message", metadata: toolLoopMetadata(result, profile, hop, plan.memory) };
              send({ type: "delta", text: withConsultationFailure(reply, consultFailure).content });
              await persist(reply, profile.name, null, false);
              return;
            } catch (error) {
              // The abort is the reader's own action, not a provider failure worth storing.
              if (closed) {
                await noteStopped();
                return;
              }
              if (error instanceof QuotaExceeded) {
                await persist(quotaReply(error.profile), error.profile.name, null, false);
                return;
              }
              // The tool loop records each completed model call; do not charge this notice again.
              await persist(failureReply(profile, error), profile.name, null, false);
              return;
            }
          }
          if (await overQuota(workspaceId, profile)) {
            await persist(quotaReply(profile), profile.name, null, false);
            return;
          }
          let noticeStreamed = false;
          const replyMetadata = { provider: profile.name, model: profile.model, ...(hop ? { consulted: [{ name: hop.peer.name, question: hop.question }] } : {}), ...(plan.memory.count ? { memory: plan.memory } : {}) };
          const received = await receiveChatCompletion({
            request: () => requestCompletion({
              profile: plan.profile,
              messages: finalMessages,
              maxTokens: tokenBudgetFor(plan.caps),
              stream: true,
              timeoutMs: streamTimeoutMs(),
              signal: stop.signal,
            }),
            onText: text => {
              if (consultFailure && !noticeStreamed) {
                noticeStreamed = true;
                send({ type: "delta", text: consultationNotice(consultFailure) + "\n\n" });
              }
              send({ type: "delta", text });
            },
            stopped: () => closed,
            inputTokens: estimateTokens(finalMessages.map(m => m.content).join("")),
            metadata: replyMetadata,
            recordUsage: (input, output, exact) => recordUsage(workspaceId, plan.profile.name, input, output, exact),
            persistInterrupted: reply => persist(reply, plan.profile.name, null, false),
            noteStopped: () => audit(workspaceId, agent.id, "chat.stopped", "Stopped before any reply text arrived; no answer was stored."),
          });
          if (!received) return;
          const { text: answer, finish } = received;
          // "length" is the provider saying it stopped because the output budget ran out.
          // That budget is ours (effort / maxTokens), so the row must not read as a finished answer.
          const truncated = finish === "length";
          if (!answer.trim()) throw new Error("Provider returned no text");
          // Belt and braces: if a model still emits a directive, show what it said around it
          // rather than a raw JSON blob.
          const cleaned = parseTurn(answer.trim());
          if (consultFailure && cleaned.consult && !cleaned.text.trim()) {
            await persist({ content: UNANSWERED_CONSULTATION_REQUEST, kind: "provider_error", metadata: replyMetadata }, profile.name, null, false);
            return;
          }
          const finalText = (cleaned.text || (cleaned.consult ? `I asked ${cleaned.consult.agent}: ${cleaned.consult.question}` : "")).trim();
          if (!finalText) throw new Error("Provider returned no text");
          const row = await persist({ content: finalText, kind: "message", metadata: { ...replyMetadata, ...(truncated ? { incomplete: true, truncated: true } : {}) } }, profile.name, null, false);
          if (hop) await db.insert(delegations).values({ workspaceId, messageId: row.id, fromAgentId: agent.id, toAgentId: hop.peer.id, question: hop.question, answer: hop.answer, model: profile.model, inputTokens: estimateTokens(hop.question), outputTokens: estimateTokens(hop.answer) });
        } catch (error) {
          if (closed) {
            // A reader who left mid-flight caused the abort; storing "provider error" would blame
            // the model for the human's own Stop.
          } else if (profile) {
            const notice = withConsultationFailure(failureReply(profile, error), consultFailure);
            await db.insert(messages).values({ workspaceId, agentId, role: "assistant", ...notice });
            send({ type: "reply", reply: notice });
          } else {
            console.error("Chat stream failed before a provider was chosen", agent.name, error instanceof Error ? error.message : "unknown error");
            send({ type: "error", error: error instanceof Error ? error.message : "unknown error" });
          }
        } finally {
          try { send({ type: "end", board: await board(workspaceId) }); } catch { /* client already gone */ }
          closed = true;
          // The machinery closes the controller itself when the reader aborts, so a
          // second close() here would reject the enclosing async body.
          try { controller.close(); } catch { /* already closed */ }
        }
      })();
    },
    cancel() { leave(); },
  });

  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" } });
}
