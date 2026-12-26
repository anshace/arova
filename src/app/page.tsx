"use client";

import { createContext, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type MouseEvent } from "react";
import {
  Activity, ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight, Bot, CalendarDays, Check, CircleHelp, Compass, Copy,
  Globe2, LayoutDashboard, Menu, Network, Pause, Play, Plus, RotateCcw, Settings2, ShieldCheck, SlidersHorizontal, Sparkles, Square, Sun,
  Trash2, User, Users, WandSparkles, X, Zap, ListChecks, Building2, Cpu, Gauge, Link2, PanelLeftClose, PanelLeftOpen, MessageSquare, ArrowDownLeft, Brain, Pin, PinOff, Webhook, Pencil, BookOpen, ExternalLink, Mic, type LucideIcon,
} from "lucide-react";
import { TOOL_REGISTRY, mcpSummary, resolveTools, tokenBudgetFor, type Capabilities as ToolCaps } from "@/lib/tools";
import { skillExport } from "@/lib/saved-skills";
import { SKILL_REGISTRY, resolveSkills } from "@/lib/skills";
import { parseMarkdown, splitReasoning, type Block, type Inline as MdInline } from "@/lib/markdown";
import { hueFor, hueVars, sectionColor } from "@/lib/identity";
import { describeSchedule } from "@/lib/scheduler";
import { researchBrief } from "@/lib/research";
import { compareSuiteBenchmarks } from "@/lib/suite-history";
import { describeHistoricalEvalRun, type EvalSummary } from "@/lib/evals";
import { suiteCallCeilingWarning, suiteStopEvidence } from "@/lib/suite";
import { AlwaysOn, type SchedulerInfo } from "./AlwaysOn";
import { ScheduleBuilder } from "./ScheduleBuilder";
import { ComposerAction } from "./ComposerAction";
import { ConversationSearch } from "./ConversationSearch";
import { RoutinePreflight } from "./RoutinePreflight";
import { orgTree, type OrgNode } from "@/lib/org";
import { resolveLead, summonCeiling } from "@/lib/channel";
import { teamBriefReadiness } from "@/lib/brief-readiness";
import { searchRegistry, type RegistryRow } from "@/lib/registry";
import { boardPollDelay, startBoardPolling } from "@/lib/board-polling";
import { approvalRefreshDelay } from "@/lib/approval-state";
import { attachmentOmissionNotice } from "@/lib/portable-attachments";
import { authenticatedRestoreAvailability, MAX_RESTORE_BYTES } from "@/lib/restore-availability";
import { RETENTION_MAX_DAYS, retentionFormValues, parseRetentionForm, type RetentionForm } from "@/lib/retention-policy";
import { expectedWorkspaceHeaders, WORKSPACE_CHANGED_MESSAGE } from "@/lib/workspace-context";
import { decideWorkspaceAccess } from "@/lib/workspace-access-policy";
import { credentialRevealScope, secretRevealContext, newSecretReveal, newRevealTicket, readSecretReveal, beginSecretReveal, completeSecretReveal, hideSecretReveal } from "@/lib/secret-reveal";
import { mergeEarlierMessages, submitComposerOnEnter } from "@/lib/chat-ui";
import { isOwnerBoardAction } from "@/lib/board-action-permissions";
import { ApprovalFocusBoundary } from "./ApprovalFocusBoundary";
import { AccessibleDialog } from "./AccessibleDialog";
import { destructivePlan, type DestructiveTarget } from "@/lib/destructive-action";
import { composerScope, emptyComposerDraft, newDraftSession, resetDraftSession, composerAddress, readComposerDraft, updateComposerDraft, recoverComposerDraft, invalidateDraftSession, removeComposerAttachment, branchBlocksAttachments, type ComposerDraft, type DraftAddress, type DraftEpoch } from "@/lib/composer-drafts";
import { getCompactPanelSnapshot, subscribeCompactPanel, serverCompactPanelSnapshot, sectionPanelVisible } from "@/lib/panel-navigation";
import { newTeamMemorySession, readTeamMemoryScratch, updateTeamMemoryScratch, acknowledgeMemoryDraft, acknowledgeMemoryEdit, acknowledgeMemoryProposal, type TeamMemoryScratch, type MemoryKind, type MemoryProposal } from "@/lib/team-memory-scratch";
import { newLiveTurn, liveTurnInSession, liveTurnForConversation, updateLiveTurn, invalidateTurnRequest, sameEpoch, hasStoredPending, type LiveTurn, type TurnOrigin, type TurnRequest } from "@/lib/live-turn";

type ScopedTurnRequest = TurnRequest & { workspaceId: string };

type Agent = { id: string; name: string; role: string; instructions: string; avatar: string; status: string; provider: string; teamId: string | null; managerId: string | null; capabilities: Capabilities };
/** A row belongs to one seat's thread or to one organisation's channel — `teamId` set means channel. */
type Message = { id: string; agentId: string | null; teamId: string | null; role: string; content: string; kind: string; metadata: Record<string, unknown>; attachments?: { id: string; name: string; mime: string; size: number }[] | null; createdAt: string };
const EMPTY_LIVE_POSTS: Message[] = [];
type Routine = { id: string; agentId: string; name: string; description: string; schedule: string; timezone: string; enabled: boolean; lastRunAt: string | null; nextRunAt: string | null; lastStatus: string | null; failStreak: number };
type Run = { queueOwnership?: "unlinked" | "lease-recorded" | "unconfirmed"; longRunning?: boolean; id: string; agentId: string; routineId: string | null; agentVersionId: string | null; title: string; status: string; summary: string; initiator: string; startedAt: string; completedAt: string | null };
type Step = { id: string; runId: string; title: string; detail: string; createdAt: string };
type Approval = { id: string; agentId: string; title: string; detail: string; status: string; createdAt: string };
type Profile = { name: string; label: string; model: string; configured: boolean; builtIn: boolean; modelPinned?: boolean; maxContextTokens: number };
type ModelSelection = { name: string; model: string; auto: boolean; served: boolean; checkedAt: number; suggestion?: string };
type Usage = { provider: string; calls: number; inputTokens: number; outputTokens: number; estimated: boolean; costUsd?: number | null };
type Capabilities = {
  tools: string[]; deniedTools: string[]; permissionMode: "default" | "plan" | "auto";
  toolLoop: boolean; captureMemory: boolean;
  canConsult: string[]; canHandoffTo: string[]; effort: "low" | "medium" | "high";
  maxTurns: number | null; modelParams: { temperature?: number; maxTokens?: number };
  mcpServers: { name: string; transport: string; url?: string; credential?: string; ephemeralSession?: boolean; modelSession?: boolean }[]; mcpInheritance: unknown; skills: string[];
};
type Team = { id: string; name: string; brief: string; createdAt: string; leadAgentId: string | null; creatorAgentId: string | null };
/** What an organisation recorded. Scoped to its team, authored by a seat or by the human. */
type Memory = { id: string; workspaceId: string; teamId: string; agentId: string | null; kind: "note" | "decision" | "glossary"; text: string; sourceIds: string[]; supersedes: string | null; pinned: boolean; lastUsedAt: string | null; hits: number; createdAt: string };
/** A bearer token that lets something outside the app brief one organisation. `token` is a digest — only the preview is recognisable. */
type Trigger = { id: string; teamId: string; token?: string; tokenPreview?: string | null; label: string; enabled: boolean; lastFiredAt: string | null; hits: number; createdAt: string };
/** Spec 36 — a responsibility checked on a cadence, the watches observing for it, and the deduplicated inbox. */
type Goal = { id: string; title: string; description: string; successCriteria: string; cadence: string; status: string; lastCheckedAt: string | null; nextCheckAt: string | null; createdBy: string; createdAt: string };
type Watch = { id: string; goalId: string | null; title: string; url: string; condition: string; comparator: string; cadence: string; lastHash: string | null; lastObservation: string | null; enabled: boolean; lastCheckedAt: string | null; nextCheckAt: string | null; failStreak: number; lastError: string | null; createdAt: string };
type AttentionItem = { id: string; kind: string; severity: string; title: string; body: string; evidence: Record<string, unknown>; dedupeKey: string; status: string; lastSeenAt: string; createdAt: string; resolvedAt: string | null };
/** The vault's row as the browser may see it: a label and metadata, never an envelope. */
type VaultCredential = { id: string; label: string; kind: string; createdBy: string; lastUsedAt: string | null; createdAt: string };
type Skill = { id: string; scope: string; teamId: string | null; agentId: string | null; name: string; slug: string; description: string; status: string; instructions: string; toolGrants: string[]; currentVersion: number; versions: number; uses: number; lastUsedAt: string | null; sourceRunId: string | null; createdBy: string; createdAt: string; updatedAt: string };
type SlackConnection = { id: string; kind: string; name: string; externalId: string; allowedSenders: string[]; teamId: string | null; enabled: boolean; lastEventAt: string | null; createdAt: string };
type JobRow = { id: string; kind: string; subjectId: string | null; status: string; stalled: boolean; attempts: number; maxAttempts: number; runAt: string; lastError: string | null; createdAt: string };
type DigestRow = { id: string; cadence: string; channelId: string | null; enabled: boolean; lastSentAt: string | null; nextSendAt: string | null };
type InboxRow = { id: string; agentId: string; slug: string; token: string | null; enabled: boolean; allowedSenders: string[]; lastInboundAt: string | null; createdAt: string };
type SuiteRun = { benchmarkCaseId?: string | null; benchmarkContextId?: string | null; id: string; suiteId: string; status: string; passed: number; failed: number; skipped: number; errored: number; modelCalls: number; trigger: string; startedAt: string; finishedAt: string | null; expectedTaskCount?: number | null; availableTaskCount?: number | null; gateThreshold?: number | null; gateRequireComplete?: boolean | null; gateVerdict?: string | null };
type Seat = { name: string; role: string; instructions: string; reportsTo: string | null };
type Delegation = { id: string; messageId: string | null; fromAgentId: string; toAgentId: string; question: string; answer: string; model: string; inputTokens: number; outputTokens: number; createdAt: string };
type BoardEvent = { id: string; agentId: string | null; type: string; detail: string; createdAt: string };
/** The target is a credential, so the board sends its host and inbound token only, never the URL. */
type Channel = { id: string; teamId: string | null; name: string; kind: string; targetHost: string; token: string | null; enabled: boolean; lastDeliveryAt: string | null; lastStatus: string | null; lastError: string | null; delivered: number; failed: number; lastInboundAt: string | null; createdAt: string };
type ChannelDelivery = { id: string; channelId: string; direction: string; event: string; status: string; detail: string; runId: string | null; createdAt: string };
type EvalTask = { id: string; agentId: string; name: string; prompt: string; expected: string; createdAt: string };
type EvalResultRow = { id: string; taskId: string; agentId: string; runId: string | null; status: string; score: number; detail: string; durationMs: number; createdAt: string };
type ResearchProject = { id: string; name: string; question: string; status: string; agentId: string | null; teamId: string | null; createdAt: string; updatedAt: string; sourceCount: number; findingCount: number };
type ResearchSource = { id: string; projectId: string; url: string; host: string; title: string; excerpt: string; note: string; tag: string; pinned: boolean; addedBy: string; fetchedAt: string | null; createdAt: string };
type ResearchFinding = { id: string; projectId: string; text: string; sourceIds: string[]; createdAt: string };
type EvalSuite = { id: string; agentId: string; name: string; taskIds: string[]; callCeiling: number; status: string; passed: number; failed: number; skipped: number; errored: number; modelCalls: number; passRate: number | null; cadence?: string | null; nextRunAt?: string | null; startedAt: string | null; finishedAt: string | null; createdAt: string };
type Board = {
  workspace: { id: string; name: string; timezone: string; creatorAgentId: string | null; retentionEventsDays: number | null; retentionUsageDays: number | null };
  overview: { activeAgents: number; enabledRoutines: number; completedRuns: number; pendingApprovals: number; messagesToday: number; approvalCheckedAtMs?: number; nextApprovalExpiryMs?: number | null };
  agents: Agent[]; messages: Message[]; routines: Routine[]; runs: Run[]; steps: Step[]; approvals: Approval[];
  olderMessages: boolean;
  connections: { agentId: string; slug: string }[]; events: BoardEvent[];
  sandboxProvider: string; modelConfigured: boolean; profiles: Profile[]; modelSelections: ModelSelection[]; toolNotes: Record<string, string>;
  sandbox: { provider: string; capabilities: { graphical: boolean; pty: boolean; snapshots: boolean; takeover: boolean; persistentHome: boolean; multiScreen: boolean } };
  sandboxes: { id: string; agentId: string; provider: string; status: string; minutesUsed: number; createdAt: string }[];
  auth: { providers: { name: string; label: string }[]; incomplete: { name: string; missing: string[] }[]; requireSignin: boolean };
  identity: { signedIn: { name: string; email: string; role: string } | null; workspaces: { id: string; name: string; role: string; paused: boolean }[]; people: { id: string; name: string; email: string; role: string; addedAt: string; lastSeenAt: string | null; sessions: number }[] };
  teams: Team[]; delegations: Delegation[]; memories: Memory[]; triggers: Trigger[];
  channels: Channel[]; channelDeliveries: ChannelDelivery[];
  evals: { tasks: EvalTask[]; results: EvalResultRow[]; suites: EvalSuite[]; summary: EvalSummary };
  research: { projects: ResearchProject[]; sources: ResearchSource[]; findings: ResearchFinding[] };
  registry: RegistryRow[];
  limits: { dailyModelCalls: number; usage: Usage[]; todayCostUsd: number; pricingConfigured: boolean; maxDelegations: number };
  scheduler: SchedulerInfo;
  goals: Goal[]; watches: Watch[]; attention: AttentionItem[]; credentials: VaultCredential[]; skills: Skill[]; slackConnections: SlackConnection[]; digest: DigestRow[]; suiteRuns: SuiteRun[]; inboxes: InboxRow[];
  jobs: JobRow[];
  queue: { workerLive: boolean; lastSeenAt: string | null; pid: number | null; staleWindowMs: number; paused: boolean; pending: number; stalled: number; longRunningRuns?: number };
  toolPolicy: { allowedHosts: number; credentialKeyConfigured: boolean };
};
type Pane = "overview" | "org" | "scheduler" | "tools" | "settings" | "channel" | "research";
type Tone = "ran" | "waiting" | "fault" | "idle";

const faces: Record<string, LucideIcon> = { sparkles: Sparkles, globe: Globe2, palette: WandSparkles, sun: Sun, bot: Bot, zap: Zap };
/** Tools that genuinely execute in the server process — the registry is the only source of this claim. */
const localToolSpecs = TOOL_REGISTRY.filter(t => t.available && (t.kind === "local" || t.id === "web_fetch"));
const zones = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Sao_Paulo", "Europe/London", "Europe/Paris", "Europe/Berlin", "Africa/Lagos", "Asia/Dubai", "Asia/Kolkata", "Asia/Dhaka", "Asia/Singapore", "Asia/Shanghai", "Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland", "UTC"];

const clock = (s: string) => new Date(s).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const stamp = (s: string) => `${new Date(s).toLocaleDateString("en-US", { month: "2-digit", day: "2-digit" })} ${new Date(s).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
const dayLabel = (s: string) => new Date(s).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
const ago = (s: string) => { const ms = Date.now() - new Date(s).getTime(); if (ms < 6e4) return "now"; if (ms < 36e5) return `${Math.floor(ms / 6e4)}m`; if (ms < 864e5) return `${Math.floor(ms / 36e5)}h`; return `${Math.floor(ms / 864e5)}d`; };
const agoTo = (s: string, now: number) => { const ms = new Date(s).getTime() - now; if (ms < 6e4) return "1m"; if (ms < 36e5) return `${Math.floor(ms / 6e4)}m`; if (ms < 864e5) return `${Math.floor(ms / 36e5)}h`; return `${Math.floor(ms / 864e5)}d`; };
/** The server's own budgeting rule, so the figure on screen means the same thing as the one in the code. */
const est = (s: string) => Math.ceil(s.length / 4);

/** Reformat an ISO instant embedded in stored prose; the words around it are untouched. */
const humanStamps = (text: string) => text.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, m => { const d = new Date(m); return Number.isNaN(d.getTime()) ? m : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`; });

/** What a reply may claim about memory: only the ids the server recorded as used, never a guess. */
const memoryNote = (metadata: Record<string, unknown> | undefined) => {
  const mem = metadata?.memory as { count?: number; chars?: number } | undefined;
  return mem?.count ? ` · from ${mem.count} org ${mem.count === 1 ? "memory" : "memories"} (${mem.chars ?? 0} chars)` : "";
};

const toneOf = (status: string, sample = false) => (sample ? "idle" : status === "COMPLETED" || status === "APPROVED" ? "ran" : ["FAILED", "CANCELLED", "TIMED_OUT", "REJECTED"].includes(status) ? "fault" : ["WAITING_FOR_TOOL", "QUEUED", "RUNNING", "PENDING"].includes(status) ? "waiting" : "idle");
/** Seeded rows describe a run that never happened; they must never wear the green of a real one. */
const isSample = (run: Run) => run.summary.startsWith("Sample run:");
const State = ({ status, sample = false }: { status: string; sample?: boolean }) => <span className={`chip ${toneOf(status, sample)}`}><i />{sample ? "sample" : status.replaceAll("_", " ").toLowerCase()}</span>;
/** Reasoning that arrived in the answer channel: folded and labelled, never deleted. A reply that
 * was nothing but reasoning must not render as an empty row — the fold opens and says so. */
const ReasoningFold = ({ text, model, streaming = false, truncated = false }: { text: string; model?: string; streaming?: boolean; truncated?: boolean }) => {
  const r = splitReasoning(text);
  if (!r.reasoning) return null;
  const only = !r.answer && !streaming;
  const label = streaming ? "reasoning · still writing" : only && truncated ? "reasoning filled the output budget · no answer followed" : only ? "reasoning only · no answer followed" : "reasoning";
  return <details className={`reasoning ${only ? "only" : ""}`} open={only}>
    <summary>{label} · verbatim from {model ?? "the model"}</summary>
    <div className="reasoning-body">{r.reasoning}</div>
  </details>;
};
const FaceIcon = ({ agent, size = 15 }: { agent: Pick<Agent, "avatar" | "name">; size?: number }) => { const F = faces[agent.avatar]; return F ? <F size={size} strokeWidth={1.9} /> : <span className="face-mono" style={{ fontSize: size * 0.62 }}>{agent.name.trim().charAt(0).toUpperCase() || "?"}</span>; };

/** A proposed chart inside a card: rows, not openable seats — the seats do not exist yet. */
function OrgBranch({ node, depth, onPick, current }: { node: OrgNode; depth: number; onPick?: (name: string) => void; current?: string }) {
  return <>
    <button type="button" className={`org-row ${current === node.name ? "on" : ""}`} style={{ paddingLeft: 10 + depth * 15 }} disabled={!onPick} onClick={() => onPick?.(node.name)}>
      <span className="org-tick" data-depth={depth} />
      <b>{node.name}</b>
      <span className="org-role">{node.role ?? ""}</span>
      {node.descendants > 0 && <span className="org-count">{node.descendants}</span>}
    </button>
    {node.children.map(c => <OrgBranch key={c.name} node={c} depth={depth + 1} onPick={onPick} current={current} />)}
  </>;
}

function MdInlineNodes({ nodes }: { nodes: MdInline[] }) {
  return <>{nodes.map((n, i) => n.kind === "code" ? <code className="inline-code" key={i}>{n.text}</code>
    : n.kind === "strong" ? <strong key={i}>{n.text}</strong>
    : n.kind === "em" ? <em key={i}>{n.text}</em>
    : n.kind === "link" ? <a key={i} href={n.href} target="_blank" rel="noreferrer noopener">{n.text}</a>
    : <span key={i}>{n.text}</span>)}</>;
}

function CodeBlock({ block }: { block: Extract<Block, { kind: "code" }> }) {
  return <div className="code">
    <div className="code-bar"><span className="code-lang">{block.lang ?? "code"}</span><CopyBtn text={block.text} label="Copy" /></div>
    <pre><code>{block.text}</code></pre>
  </div>;
}

/**
 * Model output through `parseMarkdown` into React nodes. Never `dangerouslySetInnerHTML`:
 * a reply can contain anything, and only these known node types may become elements.
 */
function RichText({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return <div className="rich">{blocks.map((b, i) => {
    switch (b.kind) {
      case "code": return <CodeBlock block={b} key={i} />;
      case "rule": return <hr className="md-rule" key={i} />;
      case "heading": return b.level === 2 ? <h3 className="md-h2" key={i}><MdInlineNodes nodes={b.inline} /></h3> : <h4 className="md-h3" key={i}><MdInlineNodes nodes={b.inline} /></h4>;
      case "quote": return <blockquote className="md-quote" key={i}><MdInlineNodes nodes={b.inline} /></blockquote>;
      case "list": return b.ordered
        ? <ol className="md-list" key={i}>{b.items.map((it, j) => <li key={j}><MdInlineNodes nodes={it} /></li>)}</ol>
        : <ul className="md-list" key={i}>{b.items.map((it, j) => <li key={j}><MdInlineNodes nodes={it} /></li>)}</ul>;
      default: return <p className="md-p" key={i}><MdInlineNodes nodes={b.inline} /></p>;
    }
  })}</div>;
}

/** One seat on the board — the organisation tree and the unaffiliated list render through this.
 * The dot answers "what is this seat doing" from stored rows; the time is the last stored message. */
function SeatNode({ selected, agent, secondary, dot, count, lastAt, indent = 0, onSelect }: {
  selected: boolean; agent: Pick<Agent, "id" | "name" | "avatar" | "status">; secondary: string; dot: Tone; count: number; lastAt?: string; indent?: number; onSelect?: () => void;
}) {
  const body = <>
    <span className="node-tile"><FaceIcon agent={agent} /></span>
    <span className="node-body">
      <span className="node-line">
        <i className={`dot ${dot}`} title={`${dot === "ran" ? "a run is recorded as running or queued" : dot === "waiting" ? "waiting or needs inspection: review runs, tools, decisions and schedules" : dot === "fault" ? "its last run faulted" : "idle"}`} />
        <strong>{agent.name}</strong>
        {agent.status !== "ACTIVE" && <span className="node-pause">paused</span>}
        <span className="node-count">{count}</span>
        <time>{lastAt ? ago(lastAt) : ""}</time>
      </span>
      <span className="node-sub">{secondary}</span>
    </span>
  </>;
  const style = { ...hueVars(hueFor(agent.id)), "--depth": indent } as CSSProperties;
  return onSelect
    ? <button type="button" className={`node ${selected ? "on" : ""}`} style={style} onClick={onSelect}>{body}</button>
    : <div className={`node ${selected ? "on" : ""}`} style={style}>{body}</div>;
}

/** Copies what is on screen. No claim, no network call, no invented "saved" state. */
function CopyBtn({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1800); return () => clearTimeout(t); }, [done]);
  return <button type="button" className="copy-btn" onClick={async () => {
    try { await navigator.clipboard.writeText(text); setDone(true); } catch { setDone(false); }
  }} aria-label={label}><Check size={12} style={{ opacity: done ? 1 : 0 }} />{done ? "copied" : <><Copy size={12} />{label}</>}</button>;
}

/** These proposal rows are render-only; the parent supplies the event action that owns
 * the current turn/board refs. No proposal decision is run while building the message tree. */
function MessageProposalActions({ m, agent, data, writeBlocked, busy, onAction }: {
  m: Message; agent: Agent; data: Board; writeBlocked: boolean; busy: boolean;
  onAction: (action: string, payload?: Record<string, unknown>, say?: string) => Promise<unknown>;
}) {
  return <>
    {m.kind === "org_proposal" && <div className="team-card">
      {(() => {
        const seats = (m.metadata?.agents as Seat[] ?? []).filter(x => x && x.name);
        const team = String(m.metadata?.team ?? "New organisation");
        return <>
          <div className="team-card-head"><span className="mark"><Network size={13} /></span><div><strong>{team}</strong><span>{seats.length} seats · nothing created yet · they would report to {agent.name}</span></div></div>
          <div className="org-chart">{orgTree(seats).map(node => <OrgBranch key={node.name} node={node} depth={0} />)}</div>
          <div className="team-card-foot">
            <span>Confirm and every seat exists inside one organisation, able to ask any other seat in it. The top of the chart becomes the lead you brief, and its summons post in that channel.</span>
            <button className="primary" disabled={writeBlocked || busy} onClick={() => onAction("createOrg", { team, brief: String(m.metadata?.brief ?? ""), members: seats, provider: agent.provider, managerId: agent.id, onBehalfOf: agent.id }, `${team} founded with ${seats.length} seats`)}>Create {seats.length} seats<ArrowRight size={14} /></button>
          </div>
        </>;
      })()}
    </div>}
    {m.kind === "team_proposal" && <div className="team-card">
      <div className="team-card-head"><span className="mark"><Users size={13} /></span><div><strong>{String(m.metadata?.team ?? "New team")}</strong><span>{(m.metadata?.agents as { name: string; role: string }[] ?? []).length} teammates · nothing created yet</span></div></div>
      <ul className="team-roster">{(m.metadata?.agents as { name: string; role: string; instructions: string }[] ?? []).map(a => <li key={a.name}><b>{a.name}</b><span>{a.role}</span><em>{a.instructions}</em></li>)}</ul>
      <div className="team-card-foot">
        <span>They will be able to consult each other on your next question.</span>
        <button className="primary" disabled={writeBlocked || busy} onClick={() => onAction("createTeam", { team: String(m.metadata?.team ?? "New team"), agents: m.metadata?.agents ?? [], provider: agent.provider, onBehalfOf: agent.id }, "Team created")}>Create team<ArrowRight size={14} /></button>
      </div>
    </div>}
    {m.metadata?.handoffFrom ? <div className="consult">
      <div className="consult-head"><ArrowLeft size={13} /><span><b>{String(m.metadata.handoffFrom)}</b> handed this turn to <b>{String(m.metadata?.authoredByName ?? agent.name)}</b></span><time className="mono">{clock(m.createdAt)}</time></div>
      <p className="consult-q">{String(m.metadata?.reason ?? "")}</p>
    </div> : null}
    {m.kind === "approval_request" ? (() => {
      const approval = data.approvals.find(a => a.id === String(m.metadata?.approvalId));
      const pending = approval?.status === "PENDING" && !approval.detail.startsWith("Sample approval");
      return <div className="propose">
        <div style={{ minWidth: 0 }}><b>{String(m.metadata?.title ?? "Approval needed")}</b><span> · {String(m.metadata?.detail ?? "")}</span></div>
        {pending && approval ? <span className="propose-actions"><button disabled={writeBlocked} className="ghost" aria-disabled={busy} data-approval-id={approval.id} data-approval-destination={`approval-message-${m.id}`} onClick={() => { if (!busy) void onAction("decideApproval", { approvalId: approval.id, decision: "REJECTED" }, "Rejected"); }}>Reject</button><button disabled={writeBlocked} className="primary" aria-disabled={busy} data-approval-id={approval.id} data-approval-destination={`approval-message-${m.id}`} onClick={() => { if (!busy) void onAction("decideApproval", { approvalId: approval.id, decision: "APPROVED" }, "Recorded. Nothing was sent."); }}>Approve</button></span>
          : <span className="hint" id={`approval-message-${m.id}`} tabIndex={-1}>{approval?.status === "REAPPROVAL_REQUIRED" ? "Reapproval required — ask the seat to raise a fresh request." : approval?.status === "EXPIRED" ? "Expired — ask the seat to raise a fresh request." : approval?.status === "APPROVED" ? "Approved" : approval?.status === "REJECTED" ? "Rejected" : "No actionable approval in this view."}</span>}
      </div>;
    })() : null}
    {m.kind === "routine_proposal" && <div className="propose">
      <div style={{ minWidth: 0 }}><b>{String(m.metadata?.name ?? "New routine")}</b><span> · {String(m.metadata?.schedule ?? "Every day at 8:00 AM")} · {data.workspace.timezone}</span>
        <RoutinePreflight compact seat={agent} profiles={data.profiles} usage={data.limits.usage} dailyModelCalls={data.limits.dailyModelCalls} scheduler={data.scheduler.headline} /></div>
      <button className="primary" disabled={writeBlocked || busy} onClick={() => onAction("createRoutine", { agentId: agent.id, name: String(m.metadata?.name ?? "New routine"), description: String(m.metadata?.description ?? ""), schedule: String(m.metadata?.schedule ?? "Every day at 8:00 AM") }, "Routine saved")}>Save<ArrowRight size={14} /></button>
    </div>}
  </>;
}

const ReadOnlyWorkspace = createContext(true);
// A same-document origin is immutable; use the server snapshot during hydration.
const subscribeOrigin = () => () => {};
const browserOrigin = () => window.location.origin;
const serverOrigin = () => "";
const browserBootEvent = "arova:browser-boot-state";
const subscribeBrowserBoot = (notify: () => void) => {
  for (const event of ["storage", "popstate", browserBootEvent]) window.addEventListener(event, notify);
  return () => { for (const event of ["storage", "popstate", browserBootEvent]) window.removeEventListener(event, notify); };
};
const redirectAuthNotice = () => new URLSearchParams(window.location.search).get("auth") ?? "";
const rememberedSeat = () => {
  try { return window.localStorage.getItem("arova.lastAgent") ?? ""; }
  catch { return ""; }
};

export default function Workbench() {
  const [data, setData] = useState<Board | null>(null);
  const displayedWorkspace = useRef<string | null>(null);
  const restoreAvailability = authenticatedRestoreAvailability(!!data?.auth.requireSignin, data?.identity.signedIn?.role ?? null);
  // This is an affordance derived from the rendered board, never authorization. The server
  // resolves the real current session/demo cookie again for every mutation.
  const composerAccess = data ? decideWorkspaceAccess(
    data.identity.signedIn ? { workspaceId: data.workspace.id, role: data.identity.signedIn.role } : null,
    data.workspace.id, data.auth.requireSignin, "write"
  ) : null;
  const canCompose = composerAccess?.ok === true;
  const writeBlocked = !canCompose;
  const ownerWriteBlocked = writeBlocked || (!!data?.identity.signedIn && data.identity.signedIn.role !== "owner");
  const composerBlockedReason = data?.identity.signedIn?.role === "viewer"
    ? "Read-only workspace. Ask its owner for operator access to send messages or briefs."
    : composerAccess && !composerAccess.ok ? composerAccess.error : "A writable workspace is required to send messages or briefs.";
  const [workspaceChoice, setWorkspaceChoice] = useState("");
  const [restoreNotice, setRestoreNotice] = useState("");
  const selectedWorkspace = data?.identity.workspaces?.some(w => w.id === workspaceChoice) ? workspaceChoice : data?.workspace.id ?? "";
  const [loading, setLoading] = useState(true);
  const [signInProviders, setSignInProviders] = useState<Board["auth"]["providers"] | null>(null);
  const [authNotice, setAuthNotice] = useState("");
  const [agentId, setAgentId] = useState<string | null>(null);
  const [pane, setPane] = useState<Pane | null>("overview");
  const [channelId, setChannelId] = useState<string | null>(null);
  // Unsent work belongs to the exact conversation, never to a changing selection on the bench.
  const [draftSession, setDraftSession] = useState(newDraftSession);
  const scope = data ? composerScope(data.workspace.id, data.identity.signedIn) : null;
  if (draftSession.scope !== scope) setDraftSession(resetDraftSession(draftSession, scope));
  const activeSeatId = data?.agents.find(a => a.id === agentId)?.id ?? data?.agents[0]?.id ?? null;
  const addressFor = (kind: "agent" | "team", id: string | null) =>
    draftSession.scope === scope ? composerAddress(draftSession, kind, id) : null;
  const draftAddress = pane === "channel" && data?.teams.some(t => t.id === channelId)
    ? addressFor("team", channelId)
    : !pane ? addressFor("agent", activeSeatId) : null;
  const activeDraft = readComposerDraft(draftSession, draftAddress);
  const composerActionKey = draftAddress ? `${draftAddress.generation}:${draftAddress.key}` : "unbound";
  const { text: draft, files: pendingFiles, branching } = activeDraft;
  const branchAttachmentsBlocked = branchBlocksAttachments(activeDraft);
  const updateDraftAt = (address: DraftAddress | null, update: (current: ComposerDraft) => ComposerDraft) =>
    setDraftSession(session => updateComposerDraft(session, address, update));
  const setDraft = (next: string | ((current: string) => string)) =>
    updateDraftAt(draftAddress, current => ({ ...current, text: typeof next === "function" ? next(current.text) : next }));
  const turnRequest = useRef<ScopedTurnRequest | null>(null);
  const [liveTurn, setLiveTurn] = useState<LiveTurn<Message> | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  // Keep the existing single-turn lock even when the reader is in another conversation.
  const busy = actionBusy || !!liveTurn;
  const sessionTurn = scope === draftSession.scope ? liveTurnInSession(liveTurn, draftSession) : null;
  const activeTurn = liveTurnForConversation(sessionTurn, draftAddress);
  const otherTurn = sessionTurn && !activeTurn ? sessionTurn : null;
  const stream = activeTurn?.stream ?? "";
  const pending = activeTurn?.pending ?? null;
  const consulting = activeTurn?.consulting ?? null;
  const toolState = activeTurn?.toolState ?? null;
  const livePosts = activeTurn?.posts ?? EMPTY_LIVE_POSTS;
  const liveRunId = activeTurn?.runId ?? null;
  const clearDraftSession = useCallback((origin?: DraftEpoch) => {
    invalidateTurnRequest(turnRequest.current, origin);
    setDraftSession(session => invalidateDraftSession(session, origin));
  }, []);
  const { scope: draftScope, generation: draftGeneration } = draftSession;
  useEffect(() => {
    const request = turnRequest.current;
    if (request && (scope !== draftScope || !sameEpoch(request.origin.address, { scope: draftScope, generation: draftGeneration }))) invalidateTurnRequest(request);
  }, [scope, draftScope, draftGeneration]);
  const [toast, setToast] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [rail, setRail] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const compactPanel = useSyncExternalStore(subscribeCompactPanel, getCompactPanelSnapshot, serverCompactPanelSnapshot);
  const panelVisible = sectionPanelVisible(compactPanel, panelOpen, rail);
  const drawerVisible = compactPanel && rail;
  const [agentTab, setAgentTab] = useState<"all" | "active" | "paused">("all");
  const [orgTab, setOrgTab] = useState<"teams" | "bench">("teams");
  const [orgSel, setOrgSel] = useState<string | null>(null);
  const [autoTab, setAutoTab] = useState<"routines" | "runs" | "always-on" | "evals" | "goals">("routines");
  const [toolsTab, setToolsTab] = useState<"connectors" | "local" | "mcp" | "channels" | "sandbox" | "vault" | "skills">("connectors");
  const [sandboxAgent, setSandboxAgent] = useState("");
  const [sandboxCommand, setSandboxCommand] = useState("echo arova-sandbox-ok");
  const [sandboxResult, setSandboxResult] = useState<{ ok: boolean; output?: string; error?: string; provider?: string; runId?: string } | null>(null);
  const [consoleTool, setConsoleTool] = useState("calc");
  const [consoleAgent, setConsoleAgent] = useState("");
  const [consoleInput, setConsoleInput] = useState("");
  const [toolRuns, setToolRuns] = useState<Record<string, { ok: boolean; output?: string; error?: string }>>({});
  const [settingsTab, setSettingsTab] = useState<"workspace" | "models" | "limits" | "registry">("workspace");
  const teamSaveTicket = useRef(0);
  const [teamSaveFailed, setTeamSaveFailed] = useState(false);
  const [teamForm, setTeamForm] = useState({ name: "", brief: "" });
  const [channelForm, setChannelForm] = useState({ name: "", kind: "webhook", target: "", teamId: "", credentialLabel: "" });
  // A known stale-workspace notice also hides temporary credentials while preserving ordinary drafts.
  const revealScope = credentialRevealScope(toast === WORKSPACE_CHANGED_MESSAGE ? null : scope, data?.auth.requireSignin ?? false, data?.identity.signedIn?.role ?? null);
  const channelRevealContext = secretRevealContext(draftSession, revealScope, pane === "tools" && toolsTab === "channels" ? "channel-creation" : null);
  const [channelReveal, setChannelReveal] = useState(() => newSecretReveal<{ id: string; token: string }>(channelRevealContext));
  if (channelReveal.context !== channelRevealContext) setChannelReveal(newSecretReveal<{ id: string; token: string }>(channelRevealContext));
  const channelRevealValue = readSecretReveal(channelReveal, channelRevealContext);
  const channelOutput = channelRevealValue && data?.channels.some(c => c.id === channelRevealValue.id) ? channelRevealValue : null;
  const [evalForm, setEvalForm] = useState({ name: "", agentId: "", prompt: "", expected: "" });
  const [suiteForm, setSuiteForm] = useState<{ name: string; agentId: string; callCeiling: number; taskIds: string[]; cadence: string }>({ name: "", agentId: "", callCeiling: 10, taskIds: [], cadence: "" });
  const suiteSetupWarning = suiteCallCeilingWarning(suiteForm.taskIds.length, suiteForm.callCeiling);
  const [researchId, setResearchId] = useState<string | null>(null);
  const [researchForm, setResearchForm] = useState({ name: "", question: "", agentId: "", teamId: "" });
  const [researchSaveFailed, setResearchSaveFailed] = useState(false);
  const researchSaveTicket = useRef(0);
  const dismissResearch = () => {
    researchSaveTicket.current += 1;
    setResearchSaveFailed(false);
    setDialog(null);
  };
  const [goalForm, setGoalForm] = useState({ title: "", description: "", successCriteria: "", cadence: "Every day at 8:00 AM" });
  const [watchForm, setWatchForm] = useState({ title: "", url: "", condition: "changed", comparator: "", cadence: "Every hour", goalId: "" });
  const [watchForGoal, setWatchForGoal] = useState<string | null>(null);
  const [digestForm, setDigestForm] = useState({ cadence: "Every weekday at 8:00 AM", channelId: "" });
  const [promoteExpected, setPromoteExpected] = useState("");
  const [pushState, setPushState] = useState<{ configured: boolean; publicKey?: string } | null>(null);
  useEffect(() => { fetch("/api/push/vapid").then(r => r.json()).then(j => setPushState(j)).catch(() => setPushState({ configured: false })); }, []);
  /** Spec 56 — subscribe this browser: register the worker, ask permission, send the subscription. */
  const enablePush = async () => {
    if (writeBlocked || !pushState?.configured || !pushState.publicKey) return;
    try {
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushState.publicKey });
      const r = await fetch("/api/push/subscribe", { method: "POST", headers: { "content-type": "application/json", ...expectedWorkspaceHeaders(data?.workspace.id) }, body: JSON.stringify(sub.toJSON()) });
      if (r.ok) setToast("Push enabled — approvals and urgent attention will reach this browser.");
      else setToast((await r.json().catch(() => ({}))).error ?? "Push could not be enabled.");
    } catch { setToast("Push was refused by the browser or is unavailable."); }
  };
  const [retentionForm, setRetentionForm] = useState<RetentionForm>({ events: "", usage: "" });
  const [retentionScope, setRetentionScope] = useState<string | null>(null);
  // Keep an unsaved retention edit across polls, never across workspace/account changes.
  if (retentionScope !== scope) {
    setRetentionScope(scope);
    setRetentionForm(data ? retentionFormValues(data.workspace.retentionEventsDays, data.workspace.retentionUsageDays) : { events: "", usage: "" });
  }
  const [recordingAddress, setRecordingAddress] = useState<DraftAddress | null>(null);
  const dictating = !!(recordingAddress && canCompose && draftAddress && sameEpoch(recordingAddress, draftAddress) && recordingAddress.key === draftAddress.key);
  // Recording state, like drafts, is addressed to a specific conversation. Stop showing it
  // immediately on a context change; the layout cleanup independently stops the tracks.
  if (recordingAddress && !dictating) setRecordingAddress(null);
  const dictationRef = useRef<{ address: DraftAddress; stream: MediaStream | null; recorder: MediaRecorder | null } | null>(null);
  const dictationContext = useRef({ allowed: canCompose, epoch: { scope: draftSession.scope, generation: draftSession.generation } });
  const discardCapture = useCallback(() => {
    const capture = dictationRef.current;
    dictationRef.current = null;
    if (!capture) return;
    const recorder = capture.recorder;
    if (recorder) {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      recorder.onerror = null;
      try { if (recorder.state !== "inactive") recorder.stop(); } catch { /* the tracks still must stop */ }
    }
    capture.stream?.getTracks().forEach(track => track.stop());
  }, []);
  useLayoutEffect(() => {
    dictationContext.current = { allowed: canCompose, epoch: { scope: draftSession.scope, generation: draftSession.generation } };
    const capture = dictationRef.current;
    // A recorder must never remain active behind a read-only or different conversation.
    if (capture && (!canCompose || !draftAddress || !sameEpoch(capture.address, draftAddress) || capture.address.key !== draftAddress.key)) {
      discardCapture();
    }
  });
  useEffect(() => () => discardCapture(), [discardCapture]);
  /** Spec 52 — the microphone transcribes into the original draft; only an intentional stop
   * sends audio. Losing the source conversation/session discards any pending capture. */
  const toggleDictation = async () => {
    if (!canCompose || !draftAddress) return;
    const previous = dictationRef.current;
    if (previous) {
      if (previous.recorder && previous.recorder.state !== "inactive") {
        try { previous.recorder.stop(); } catch { discardCapture(); setRecordingAddress(null); }
      } else { discardCapture(); setRecordingAddress(null); }
      return;
    }
    const address = draftAddress;
    const capture = { address, stream: null as MediaStream | null, recorder: null as MediaRecorder | null };
    dictationRef.current = capture;
    setRecordingAddress(address); // the permission request itself can be cancelled
    const currentSession = () => dictationContext.current.allowed && sameEpoch(address, dictationContext.current.epoch);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (dictationRef.current !== capture) { stream.getTracks().forEach(track => track.stop()); return; }
      capture.stream = stream;
      const recorder = new MediaRecorder(stream);
      capture.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      recorder.onerror = () => {
        if (dictationRef.current !== capture) return;
        discardCapture(); setRecordingAddress(null); setToast("The microphone recording failed.");
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach(track => track.stop());
        if (dictationRef.current !== capture) return;
        dictationRef.current = null;
        setRecordingAddress(null);
        if (!currentSession()) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        const form = new FormData();
        form.append("audio", blob, "dictation.webm");
        setToast("Transcribing…");
        const r = await fetch("/api/transcribe", { method: "POST", headers: expectedWorkspaceHeaders(data?.workspace.id), body: form }).catch(() => null);
        const j = r ? await r.json().catch(() => ({})) : {};
        if (!currentSession()) return;
        if (!r?.ok) { if (r?.status === 401) clearDraftSession(address); setToast(j.error ?? "The transcription failed."); return; }
        updateDraftAt(address, current => ({ ...current, text: (current.text ? current.text + " " : "") + String(j.text ?? "").trim() }));
        setToast("Transcribed into the original draft — review it, then send.");
      };
      recorder.start();
    } catch {
      if (dictationRef.current !== capture) return;
      discardCapture();
      setRecordingAddress(null);
      setToast("The microphone is not available in this browser or was refused.");
    }
  };
  const [credForm, setCredForm] = useState({ label: "", kind: "api", secret: "" });
  const [skillForm, setSkillForm] = useState({ name: "", description: "", instructions: "", toolGrants: "" });
  const [mcpCheck, setMcpCheck] = useState<Record<string, { name: string; reachable: boolean; tools: { name: string; description: string; risk: string }[]; error: string | null }[]>>({});
  const [slackForm, setSlackForm] = useState({ name: "", botToken: "", signingSecret: "", externalId: "", teamId: "", allowedSenders: "" });
  const [mcpAgent, setMcpAgent] = useState("");
  const [mcpRunName, setMcpRunName] = useState("");
  const [mcpRunArgs, setMcpRunArgs] = useState("{}");
  const [mcpResult, setMcpResult] = useState<{ toolCall?: string; decision?: string; rule?: string; output?: string } | null>(null);
  const [registryQuery, setRegistryQuery] = useState("");
  const [activity, setActivity] = useState(false);
  const pickFiles = async (list: FileList | null) => {
    const address = draftAddress; // captured before the upload; switching seats cannot move its result
    if (!canCompose || !list?.length || !address) return;
    const form = new FormData();
    for (const f of Array.from(list).slice(0, 4)) form.append("files", f);
    const r = await fetch("/api/upload", { method: "POST", headers: expectedWorkspaceHeaders(data?.workspace.id), body: form }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok) { if (r?.status === 401) clearDraftSession(address); setToast(j.error ?? "The upload failed."); return; }
    const files = Array.isArray(j.attachments) ? j.attachments as ComposerDraft["files"] : [];
    updateDraftAt(address, current => ({ ...current, files: [...current.files, ...files].slice(0, 4) }));
  };
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memorySession, setMemorySession] = useState(() => newTeamMemorySession(draftSession));
  if (!sameEpoch(memorySession, draftSession)) setMemorySession(newTeamMemorySession(draftSession));
  const memoryAddress = pane === "channel" ? draftAddress : null;
  const { draft: memoryDraft, edit: memoryEdit, proposals } = readTeamMemoryScratch(memorySession, memoryAddress);
  const updateMemoryAt = (address: DraftAddress | null, update: (scratch: TeamMemoryScratch) => TeamMemoryScratch) =>
    setMemorySession(session => updateTeamMemoryScratch(session, address, update));
  const setMemoryDraft = (update: (draft: MemoryProposal) => MemoryProposal) => updateMemoryAt(memoryAddress, current => ({ ...current, draft: update(current.draft) }));
  const setMemoryEdit = (edit: TeamMemoryScratch["edit"]) => updateMemoryAt(memoryAddress, current => ({ ...current, edit }));
  const [triggerOpen, setTriggerOpen] = useState(false);
  const triggerLabelContext = secretRevealContext(draftSession, scope, pane === "channel" && draftAddress ? `trigger-label:${draftAddress.key}` : null);
  const triggerRevealContext = secretRevealContext(draftSession, revealScope, triggerOpen && pane === "channel" && draftAddress ? `trigger:${draftAddress.key}` : null);
  const [triggerPanel, setTriggerPanel] = useState(() => ({ reveal: newSecretReveal<{ id: string; token: string }>(triggerRevealContext), labelContext: triggerLabelContext, label: "" }));
  if (triggerPanel.reveal.context !== triggerRevealContext || triggerPanel.labelContext !== triggerLabelContext) setTriggerPanel({
    reveal: triggerPanel.reveal.context === triggerRevealContext ? triggerPanel.reveal : newSecretReveal<{ id: string; token: string }>(triggerRevealContext),
    labelContext: triggerLabelContext,
    label: triggerPanel.labelContext === triggerLabelContext ? triggerPanel.label : "",
  });
  const triggerLabel = triggerPanel.labelContext === triggerLabelContext ? triggerPanel.label : "";
  const setTriggerLabel = (label: string) => setTriggerPanel(current => current.labelContext === triggerLabelContext ? { ...current, label } : current);
  const triggerCreated = readSecretReveal(triggerPanel.reveal, triggerRevealContext);
  /** The origin is only known in the browser, so the copy line is filled after mount rather than rendered from a guess. */
  const origin = useSyncExternalStore(subscribeOrigin, browserOrigin, serverOrigin);
  /** A sign-in refusal arrives as a browser redirect. Reflect the observed URL during
   * hydration, then remove its transient notice exactly once without a second page load. */
  const redirectNotice = useSyncExternalStore(subscribeBrowserBoot, redirectAuthNotice, serverOrigin);
  const [handledAuth, setHandledAuth] = useState("");
  if (redirectNotice && redirectNotice !== handledAuth) {
    setHandledAuth(redirectNotice);
    setAuthNotice(redirectNotice);
    setToast(redirectNotice);
  }
  useEffect(() => {
    if (!redirectNotice || redirectAuthNotice() !== redirectNotice) return;
    window.history.replaceState(null, "", window.location.pathname);
    window.dispatchEvent(new Event(browserBootEvent));
  }, [redirectNotice]);
  const [atBottom, setAtBottom] = useState(true);
  const [dialog, setDialog] = useState<null | "agent" | "routine" | "team" | "research" | Run>(null);
  const [askDelete, setAskDelete] = useState<DestructiveTarget | null>(null);
  const deletePlan = askDelete ? destructivePlan(askDelete) : null;
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [agentForm, setAgentForm] = useState({ name: "", role: "", instructions: "", provider: "auto" });
  const [routineForm, setRoutineForm] = useState({ name: "", description: "", schedule: "Every day at 8:00 AM", agentId: "" });
  const [routineSaveFailed, setRoutineSaveFailed] = useState(false);
  const routineSaveTicket = useRef(0);
  const dismissRoutine = () => {
    routineSaveTicket.current += 1;
    setRoutineSaveFailed(false);
    setDialog(null);
  };
  const endRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelToggleRef = useRef<HTMLButtonElement>(null);
  const panelCloseRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const createdAgentFocus = useRef<string | null>(null);
  const previouslyVisibleDrawer = useRef(false);
  const dismissTeam = () => { teamSaveTicket.current += 1; setTeamSaveFailed(false); setDialog(null); };
  const dialogVisit = useRef(0);
  useLayoutEffect(() => { dialogVisit.current += 1; }, [dialog]);
  const modalOpen = !!(dialog || settingsFor || askDelete);
  const drawerOpener = useRef<HTMLElement | null>(null);
  const drawerReturnFocus = useRef(false);
  const drawerInitialFocus = useRef(false);
  const searchFocusPending = useRef(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const openDrawer = useCallback((opener: HTMLElement | null, focusClose = false) => {
    drawerOpener.current = opener;
    drawerInitialFocus.current = focusClose;
    drawerReturnFocus.current = false;
    setActivity(false);
    setRail(true);
  }, [setActivity]);
  const closeDrawer = useCallback(() => {
    drawerInitialFocus.current = false;
    searchFocusPending.current = false;
    drawerReturnFocus.current = true;
    setRail(false);
  }, []);
  useEffect(() => {
    const selectionClosedDrawer = previouslyVisibleDrawer.current && !rail;
    previouslyVisibleDrawer.current = drawerVisible;
    if (drawerVisible && drawerInitialFocus.current) {
      drawerInitialFocus.current = false;
      panelCloseRef.current?.focus({ preventScroll: true });
    }
    if (!rail && drawerReturnFocus.current) {
      drawerReturnFocus.current = false;
      const opener = drawerOpener.current;
      if (opener?.isConnected && opener.tabIndex >= 0 && !opener.closest("[inert]") && !opener.closest("#section-panel")) opener.focus({ preventScroll: true });
      else panelToggleRef.current?.focus({ preventScroll: true });
    } else if (selectionClosedDrawer && !activity && !modalOpen) {
      // Selecting a destination must not leave keyboard focus in a now-hidden drawer.
      sheetRef.current?.focus({ preventScroll: true });
    }
  }, [activity, drawerVisible, modalOpen, rail]);
  // Closing a successful creation should focus the newly opened conversation, not a vanished CTA.
  useEffect(() => {
    if (!createdAgentFocus.current || dialog || pane !== null || agentId !== createdAgentFocus.current || !data?.agents.some(a => a.id === agentId)) return;
    createdAgentFocus.current = null;
    sheetRef.current?.focus({ preventScroll: true });
  }, [agentId, data, dialog, pane]);
  useEffect(() => {
    if (!searchFocusPending.current || !panelVisible || pane !== null || !searchRef.current) return;
    searchFocusPending.current = false;
    searchRef.current.focus({ preventScroll: true });
  }, [searchFocusRequest, panelVisible, pane]);
  const earlierRequest = useRef({ pending: false, generation: 0 });
  /** One key per routine while its request is in flight: a double-click is a retry, not a second run. */
  const runKeys = useRef(new Map<string, string>());

  // One current read owns permission to install its result. Joining refresh signals
  // avoids duplicate polls, while writes invalidate any older response already in flight.
  const boardReadEpoch = useRef(0);
  const pendingBoardRead = useRef<number | null>(null);
  const load = useCallback(() => {
    if (turnRequest.current || earlierRequest.current.pending || pendingBoardRead.current === boardReadEpoch.current) return Promise.resolve();
    const ticket = ++boardReadEpoch.current;
    pendingBoardRead.current = ticket;
    const historyGeneration = earlierRequest.current.generation;
    const current = () => ticket === boardReadEpoch.current && !turnRequest.current && historyGeneration === earlierRequest.current.generation;
    // Installing data is a response callback, never synchronous work in the mount effect.
    return fetch("/api/board", { cache: "no-store" }).then(async r => {
      if (!current()) return;
      if (r.status === 401) {
        const reason = await r.json().catch(() => null);
        if (!current()) return;
        clearDraftSession();
        // A locked board must not leave its previous workspace visible after session expiry.
        setData(null);
        displayedWorkspace.current = null;
        if (reason?.code === "SIGN_IN_REQUIRED") {
          const providers: unknown[] = Array.isArray(reason.providers) ? reason.providers : [];
          setSignInProviders(providers.filter((p): p is { name: string; label: string } =>
            !!p && typeof p === "object" && "name" in p && typeof p.name === "string" && "label" in p && typeof p.label === "string"));
          return;
        }
      }
      if (!r.ok) throw new Error(`The workspace could not be loaded (${r.status}).`);
      const j = await r.json();
      // Don't overwrite a stream or an older page loaded while this request was in flight.
      if (!current()) return;
      // A different tab may have changed this session's workspace. Keep unsent work
      // in this tab's old context; do not install another tenant's board into its form state.
      if (displayedWorkspace.current && displayedWorkspace.current !== j.workspace.id) {
        setToast(WORKSPACE_CHANGED_MESSAGE);
        return;
      }
      displayedWorkspace.current = j.workspace.id;
      setSignInProviders(null);
      setAuthNotice("");
      setData(j);
    }).catch(e => {
      if (current()) setToast(e instanceof Error ? e.message : "Could not load your workspace");
    }).finally(() => {
      if (pendingBoardRead.current === ticket) pendingBoardRead.current = null;
      if (current()) setLoading(false);
    });
  }, [clearDraftSession, setToast]);

  useEffect(() => { load(); }, [load]);
  /** New workspaces default to New York. Adopt the browser's zone once so "8:00 AM" means the reader's 8:00 AM. */
  useEffect(() => {
    if (writeBlocked || !data || data.queue.paused || data.routines.length || localStorage.getItem("arova_tz_synced")) return;
    localStorage.setItem("arova_tz_synced", "1");
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (local && local !== data.workspace.timezone && data.workspace.timezone === "America/New_York") {
      void fetch("/api/board", { method: "POST", headers: { "Content-Type": "application/json", ...expectedWorkspaceHeaders(data.workspace.id) }, body: JSON.stringify({ action: "updateWorkspace", timezone: local }) }).then(() => load());
    }
  }, [data, load, writeBlocked]);
  // The server clock makes age a polling hint, never a reason to change stored status.
  const pollDelay = data ? boardPollDelay(data.runs, data.routines, data.overview.approvalCheckedAtMs ?? NaN) : null;
  const pollWorkspace = data?.workspace.id;
  useEffect(() => {
    if (pollDelay === null) return;
    return startBoardPolling(pollDelay, {
      visible: () => document.visibilityState === "visible",
      listen: cb => { document.addEventListener("visibilitychange", cb); return () => document.removeEventListener("visibilitychange", cb); },
      later: (cb, ms) => { const timer = setTimeout(cb, ms); return () => clearTimeout(timer); },
      refresh: load,
    });
  }, [pollWorkspace, pollDelay, load]);
  // Refresh once at the nearest expiry even if the workspace is idle; use server time, not the browser clock.
  const approvalCheckedAtMs = data?.overview.approvalCheckedAtMs;
  const nextApprovalExpiryMs = data?.overview.nextApprovalExpiryMs;
  useEffect(() => {
    const delay = approvalRefreshDelay(approvalCheckedAtMs, nextApprovalExpiryMs);
    if (delay === null) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      // load() intentionally does nothing while streaming or paging. Do not lose the expiry refresh.
      if (turnRequest.current || earlierRequest.current.pending) timer = setTimeout(refresh, 1000);
      else void load();
    };
    timer = setTimeout(refresh, delay);
    return () => clearTimeout(timer);
  }, [approvalCheckedAtMs, nextApprovalExpiryMs, load]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 5200); return () => clearTimeout(t); }, [toast]);
  /** Follow the reply only while the reader is at the bottom; scrolling up is a request to be left alone.
   * The container is pinned directly — scrollIntoView can climb to the document scroller and miss. */
  useEffect(() => { if (atBottom) { const b = bodyRef.current; if (b) b.scrollTop = b.scrollHeight; } }, [data?.messages.length, stream, agentId, pane, atBottom]);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const onScroll = () => setAtBottom(body.scrollHeight - body.scrollTop - body.clientHeight < 180);
    onScroll();
    body.addEventListener("scroll", onScroll, { passive: true });
    return () => body.removeEventListener("scroll", onScroll);
  }, [data, pane, agentId]);
  const hasBoard = !!data;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(String((e.target as HTMLElement | null)?.tagName));
      if (!modalOpen && hasBoard && e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setPane(null);
        if (compactPanel && !rail) openDrawer(document.activeElement instanceof HTMLElement ? document.activeElement : null);
        if (!compactPanel) setPanelOpen(true);
        searchFocusPending.current = true;
        setSearchFocusRequest(n => n + 1);
      } else if (!modalOpen && drawerVisible && e.key === "Escape") {
        e.preventDefault();
        closeDrawer();
      } else if (e.key === "Escape" && typing) (e.target as HTMLElement).blur();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeDrawer, compactPanel, drawerVisible, hasBoard, modalOpen, openDrawer, rail]);

  /** A daily driver opens where you left off, not on an overview. A first visit still gets Overview. */
  const savedSeat = useSyncExternalStore(subscribeBrowserBoot, rememberedSeat, serverOrigin);
  if (data?.agents.length && !agentId) {
    const touched = [...data.messages].reverse().find(m => data.agents.some(a => a.id === m.agentId))?.agentId;
    const next = data.agents.find(a => a.id === savedSeat)?.id ?? data.agents.find(a => a.id === touched)?.id;
    setAgentId(next ?? data.agents[0].id);
    // Only a remembered conversation moves the opening screen; no history means Overview is the honest start.
    if (next) setPane(null);
  }
  useEffect(() => {
    if (!agentId) return;
    try {
      window.localStorage.setItem("arova.lastAgent", agentId);
      window.dispatchEvent(new Event(browserBootEvent));
    } catch { /* A browser without storage can still open the workspace. */ }
  }, [agentId]);
  /** The eval form needs a seat before it can save; adopt the first one once, not on every poll. */
  const firstSeat = data?.agents[0]?.id;
  if (!evalForm.agentId && firstSeat) setEvalForm({ ...evalForm, agentId: firstSeat });
  if (!suiteForm.agentId && firstSeat) setSuiteForm({ ...suiteForm, agentId: firstSeat });
  const projects = data?.research.projects;
  if (projects?.length && (!researchId || !projects.some(p => p.id === researchId))) setResearchId(projects[0].id);
  if (!sandboxAgent && firstSeat) setSandboxAgent(firstSeat);

  async function act(action: string, payload: Record<string, unknown> = {}, say?: string) {
    if (writeBlocked || (ownerWriteBlocked && isOwnerBoardAction(action))) {
      setToast(writeBlocked ? "This workspace is read-only. Ask its owner for operator access to make changes." : "Only the workspace owner can perform this action.");
      return null;
    }
    if (turnRequest.current) { setToast("Let the running reply or brief finish before changing the workspace."); return null; }
    boardReadEpoch.current += 1;
    setActionBusy(true);
    const routineKey = action === "runRoutine" ? String(payload.routineId ?? "") : "";
    if (routineKey && !runKeys.current.has(routineKey)) runKeys.current.set(routineKey, crypto.randomUUID());
    try {
      const r = await fetch("/api/board", { method: "POST", headers: { "Content-Type": "application/json", ...expectedWorkspaceHeaders(data?.workspace.id), ...(routineKey ? { "Idempotency-Key": runKeys.current.get(routineKey)! } : {}) }, body: JSON.stringify({ action, ...payload }) });
      // Read the status before parsing: a 500 rendered as HTML must surface the server's sentence, not a JSON error.
      const j = await r.json().catch(() => ({})) as { error?: string; board: Board; [key: string]: any };
      if (r.status === 401) clearDraftSession(draftSession);
      if (!r.ok) throw new Error(j.error || `The action failed (${r.status})`);
      // Pagination must keep pages already loaded rather than replace them with the latest window.
      if (action !== "loadEarlier") { boardReadEpoch.current += 1; setData(j.board); }
      if (say) setToast(say);
      return j;
    } catch (e) {
      setToast(e instanceof Error ? e.message : "Something went wrong");
      if (action === "decideApproval") void load();
      return null;
    }
    finally { setActionBusy(false); if (routineKey) runKeys.current.delete(routineKey); }
  }

  async function restoreWorkspaceFile(file: File) {
    if (!data || !restoreAvailability.available || busy) return;
    if (file.size > MAX_RESTORE_BYTES) { setToast("That export exceeds the 32 MiB restore limit."); return; }
    const sourceId = data.workspace.id;
    setActionBusy(true);
    setRestoreNotice("");
    try {
      // Send original JSON bytes; the server validates size and every supported record.
      const r = await fetch("/api/import", { method: "POST", headers: { "content-type": "application/json", ...expectedWorkspaceHeaders(sourceId) }, body: file });
      const result = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(result.error ?? "The restore failed.");
      setRestoreNotice(result.note ?? "A separate paused workspace was restored.");
      if (typeof result.workspaceId === "string") setWorkspaceChoice(result.workspaceId);
      setToast("Restored. Select the new paused workspace in Account below to review it.");
      await load();
    } catch (error) { setToast(error instanceof Error ? error.message : "The restore failed."); }
    finally { setActionBusy(false); }
  }

  async function switchWorkspace(target: string) {
    if (!data || !target || target === data.workspace.id || busy) return;
    setActionBusy(true);
    try {
      const r = await fetch("/api/auth/workspace", { method: "POST", headers: { "content-type": "application/json", ...expectedWorkspaceHeaders(data.workspace.id) }, body: JSON.stringify({ workspaceId: target }) });
      const u = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(u.error ?? "Workspace selection failed.");
      // Reset all pane/form/draft state rather than carrying it into another authenticated tenant.
      boardReadEpoch.current += 1;
      clearDraftSession();
      window.location.reload();
    } catch (error) { setToast(error instanceof Error ? error.message : "Workspace selection failed."); }
    finally { setActionBusy(false); }
  }

  /** Assistant rows in the subject the reader was watching: one seat's thread, or one channel. */
  const rowsFor = (board: Board, subject: { agentId?: string; teamId?: string }) =>
    board.messages.filter(m => m.role === "assistant" && (subject.agentId ? m.agentId === subject.agentId : m.teamId === subject.teamId));

  /** The server writes the partial when it sees the reader go away, which is a moment after we
   * abort — so poll for the row instead of showing a reply that is not stored yet. */
  async function awaitAssistantRow(request: ScopedTurnRequest, subject: { agentId?: string; teamId?: string }, before: number, tries = 10): Promise<Board | null> {
    for (let i = 0; i < tries; i++) {
      await new Promise(r => setTimeout(r, 300));
      if (request.invalidated) return null;
      const r = await fetch("/api/board", { cache: "no-store" }).catch(() => null);
      if (request.invalidated) return null;
      if (r?.status === 401) { clearDraftSession(request.origin.address); return null; }
      if (!r?.ok) continue;
      const j = (await r.json()) as Board;
      if (request.invalidated) return null;
      if (j.workspace.id !== request.workspaceId) { setToast(WORKSPACE_CHANGED_MESSAGE); return null; }
      if (rowsFor(j, subject).length > before) return j;
    }
    return null;
  }

  const lastAnswerChars = (board: Board, subject: { agentId?: string; teamId?: string }) => {
    const last = [...rowsFor(board, subject)].reverse()[0];
    return last ? splitReasoning(last.content).answer.length : 0;
  };

  function beginTurn(origin: TurnOrigin, content: string, previous: readonly Message[]): ScopedTurnRequest | null {
    if (turnRequest.current || !data) return null;
    // A board read launched before this turn cannot replace its eventual final board.
    boardReadEpoch.current += 1;
    const request: ScopedTurnRequest = { origin, workspaceId: data.workspace.id, controller: new AbortController(), invalidated: false };
    turnRequest.current = request;
    setLiveTurn(newLiveTurn<Message>(origin, content, previous.filter(m => m.role === "user").map(m => m.id)));
    return request;
  }

  const updateTurn = (request: TurnRequest, update: (turn: LiveTurn<Message>) => LiveTurn<Message>) => {
    if (!request.invalidated) setLiveTurn(current => updateLiveTurn(current, request.origin, update));
  };

  function finishTurn(request: TurnRequest) {
    if (turnRequest.current !== request) return;
    turnRequest.current = null;
    setLiveTurn(current => updateLiveTurn(current, request.origin, () => null));
    if (request.invalidated) void load(); // refresh the gate, never reinstall that request's old board
  }

  async function send(content: string, address: DraftAddress): Promise<boolean> {
    if (!agent) return false;
    const request = beginTurn({ address, kind: "agent", id: agent.id, name: agent.name, responder: agent.name }, content, thread);
    if (!request) return false;
    const { controller } = request;
    const answeredBefore = thread.filter(m => m.role === "assistant").length;
    // Tracked outside the try so the abort message can say whether anything ever streamed.
    let streamed = "";
    try {
      const r = await fetch("/api/board", { method: "POST", headers: { "Content-Type": "application/json", ...expectedWorkspaceHeaders(request.workspaceId) }, body: JSON.stringify(branching
        ? { action: "resendFromMessage", messageId: branching.id, agentId: agent.id, content, stream: true }
        : { action: "sendMessage", agentId: agent.id, content, stream: true, ...(pendingFiles.length ? { attachments: pendingFiles } : {}) }), signal: controller.signal });
      if (request.invalidated) return false;
      if (r.status === 401) { clearDraftSession(address); return false; }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Something went wrong");
      if (!(r.headers.get("content-type") || "").includes("text/event-stream")) {
        const next = (await r.json()).board;
        if (request.invalidated) return false;
        setData(next); return true;
      }
      const reader = r.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "", answer = "", finalBoard: Board | null = null;
      while (true) {
        const { done, value } = await reader.read();
        if (request.invalidated) return false;
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const line = frame.split("\n").find(l => l.startsWith("data: "));
          if (!line) continue;
          let ev: { type: string; text?: string; board?: Board; error?: string; name?: string; status?: string; detail?: string };
          try { ev = JSON.parse(line.slice(6)); } catch { continue; }
          if (ev.type === "delta") { answer += ev.text ?? ""; streamed = answer; const text = answer; updateTurn(request, turn => ({ ...turn, stream: text, consulting: null })); }
          else if (ev.type === "tool") updateTurn(request, turn => ({ ...turn, toolState: { name: String(ev.name ?? "tool"), status: String(ev.status ?? "running"), detail: ev.detail ? String(ev.detail) : undefined } }));
          else if (ev.type === "consult") updateTurn(request, turn => ({ ...turn, consulting: { from: String((ev as { from?: string }).from), to: String((ev as { to?: string }).to), question: String((ev as { question?: string }).question) } }));
          else if (ev.type === "end") finalBoard = ev.board ?? null;
          else if (ev.type === "error") setToast(ev.error || "The reply could not be completed");
        }
      }
      if (request.invalidated) return false;
      if (!finalBoard) throw new Error("The connection dropped before the reply finished. Your message was saved.");
      setData(finalBoard);
      return true;
    } catch (e) {
      if (request.invalidated) return false;
      if (e instanceof Error && e.name === "AbortError") {
        const board = await awaitAssistantRow(request, { agentId: agent.id }, answeredBefore);
        if (request.invalidated) return false;
        if (board) setData(board); else void load();
        const chars = board ? lastAnswerChars(board, { agentId: agent.id }) : 0;
        // A stopped tool loop stores nothing, so the copy must not promise a partial nobody will see.
        setToast(board && chars
          ? `Stopped after ${chars} characters. What arrived is saved and marked partial.`
          : streamed.trim()
            ? "Stopped. The partial is still being saved — reload in a moment."
            : "Stopped before an answer was written. Nothing was stored.");
        return true;
      }
      setToast(e instanceof Error ? e.message : "Something went wrong"); return false;
    }
    finally { finishTurn(request); }
  }

  const stop = () => {
    const request = turnRequest.current;
    if (activeTurn && request?.origin === activeTurn.origin && !request.invalidated) request.controller.abort();
  };
  const stopFromEntry = (event: MouseEvent<HTMLButtonElement>) => {
    const request = turnRequest.current;
    // A focused inline Stop disappears when the live entry settles. Hand its focus to the
    // matching composer Stop; the stable action then returns it to the original composer.
    if (activeTurn && request?.origin === activeTurn.origin && !request.invalidated && event.currentTarget.ownerDocument.activeElement === event.currentTarget) {
      sheetRef.current?.querySelector<HTMLButtonElement>(".composer .stop-btn")?.focus({ preventScroll: true });
    }
    stop();
  };

  /** One page of older history, merged into the stored rows by id. The board only claims "there is
   * more" when the window actually filled, so this button never promises an empty page forever. */
  const [earlierBusy, setEarlierBusy] = useState(false);
  const loadEarlier = async () => {
    // The board and earlier pages arrive in exact database order. The server resolves
    // the first row's stored tuple, without comparing millisecond-rounded JSON dates.
    const oldest = data?.messages[0];
    if (!data || !oldest || earlierRequest.current.pending || busy) return;
    const workspaceId = data.workspace.id;
    earlierRequest.current.pending = true;
    earlierRequest.current.generation += 1;
    setEarlierBusy(true);
    try {
      const response = await fetch(`/api/history/earlier?beforeId=${encodeURIComponent(oldest.id)}`, { headers: expectedWorkspaceHeaders(workspaceId), cache: "no-store" });
      const r = await response.json().catch(() => null);
      if (!response.ok) throw new Error(r?.error ?? "Earlier history could not be read.");
      if (r?.workspaceId !== workspaceId || !Array.isArray(r.earlier) || typeof r.earlierHasMore !== "boolean") {
        setToast("Earlier history could not be read. Try again.");
        return;
      }
      setData(prev => prev?.workspace.id === workspaceId
        ? { ...prev, messages: mergeEarlierMessages(prev.messages, r.earlier as Message[]), olderMessages: r.earlierHasMore }
        : prev);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Earlier history could not be read. Try again.");
    } finally {
      earlierRequest.current.pending = false;
      setEarlierBusy(false);
    }
  };

  /**
   * Brief the organisation. This is the record Feature 11 exists to make: each teammate the lead
   * pulls in lands as its own channel post while the brief runs, and the lead's report names the
   * posts it built on. Stop is offered for the whole brief, including summons: the server aborts
   * whatever call is in flight and keeps every post that already landed.
   */
  async function brief(content: string, address: DraftAddress): Promise<boolean> {
    if (!channel || !briefLead) return false;
    const request = beginTurn({ address, kind: "team", id: channel.id, name: channel.name, responder: briefLead.name }, content, channelFeed);
    if (!request) return false;
    const { controller } = request;
    const postedBefore = (data?.messages ?? []).filter(m => m.teamId === channel.id && m.role === "assistant").length;
    // Tracked outside the try so the abort message can say whether a report ever streamed.
    let streamed = "";
    try {
      const r = await fetch("/api/board", { method: "POST", headers: { "Content-Type": "application/json", ...expectedWorkspaceHeaders(request.workspaceId) }, body: JSON.stringify({ action: "briefOrg", teamId: channel.id, content }), signal: controller.signal });
      if (request.invalidated) return false;
      if (r.status === 401) { clearDraftSession(address); return false; }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "The brief was not accepted");
      if (!(r.headers.get("content-type") || "").includes("text/event-stream")) {
        const next = (await r.json()).board;
        if (request.invalidated) return false;
        setData(next); return true;
      }
      const reader = r.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "", answer = "", finalBoard: Board | null = null;
      while (true) {
        const { done, value } = await reader.read();
        if (request.invalidated) return false;
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const line = frame.split("\n").find(l => l.startsWith("data: "));
          if (!line) continue;
          let ev: { type: string; text?: string; board?: Board; error?: string; post?: Message; runId?: string; from?: string; to?: string; question?: string };
          try { ev = JSON.parse(line.slice(6)); } catch { continue; }
          if (ev.type === "delta") { answer += ev.text ?? ""; streamed = answer; const text = answer; updateTurn(request, turn => ({ ...turn, stream: text, consulting: null })); }
          else if (ev.type === "start") updateTurn(request, turn => ({ ...turn, runId: ev.runId ?? null }));
          else if (ev.type === "consult") updateTurn(request, turn => ({ ...turn, consulting: { from: String(ev.from), to: String(ev.to), question: String(ev.question) } }));
          else if (ev.type === "post" && ev.post?.teamId === channel.id) updateTurn(request, turn => ({ ...turn, posts: [...turn.posts, ev.post!], consulting: null }));
          else if (ev.type === "end") finalBoard = ev.board ?? null;
          else if (ev.type === "error") setToast(ev.error || "The brief did not complete");
        }
      }
      if (request.invalidated) return false;
      if (!finalBoard) throw new Error("The connection dropped before the report finished. Every post that had landed is saved.");
      setData(finalBoard);
      return true;
    } catch (e) {
      if (request.invalidated) return false;
      if (e instanceof Error && e.name === "AbortError") {
        const board = await awaitAssistantRow(request, { teamId: channel.id }, postedBefore);
        if (request.invalidated) return false;
        if (board) setData(board); else void load();
        const last = board ? [...rowsFor(board, { teamId: channel.id })].reverse()[0] : null;
        // The server writes a stop row, not a report, when the brief ends this way — the toast
        // must not call that row a partial report.
        setToast(board
          ? last?.metadata?.stopped
            ? "Stopped. The brief ended without a report; the channel records what had already been gathered."
            : `Stopped after ${lastAnswerChars(board, { teamId: channel.id })} characters of the report. What had already been posted stays in the channel.`
          : streamed.trim()
            ? "Stopped. The channel rows are still being written — reload in a moment."
            : "Stopped before the brief produced anything. Nothing was stored.");
        return true;
      }
      setToast(e instanceof Error ? e.message : "Something went wrong"); return false;
    }
    // Stop or failure must not leave the client copies of posts still on screen — the stored rows
    // arrive through the board; the live copies are duplicates by then.
    finally { finishTurn(request); }
  }

  const submitBrief = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const content = draft.trim();
    if (!canCompose || !content || busy || turnRequest.current || !briefLead || !draftAddress) return;
    if (!briefReadiness.ready) { setToast(briefReadiness.reason); return; }
    const address = draftAddress;
    const submitted = activeDraft;
    updateDraftAt(address, emptyComposerDraft);
    if (!(await brief(content, address))) updateDraftAt(address, current => recoverComposerDraft(current, submitted));
  };

  const openChannel = (teamId: string) => { setChannelId(teamId); setPane("channel"); setMemoryOpen(false); setTriggerOpen(false); setTriggerLabel(""); setPanelOpen(true); setRail(false); };

  const channel = data?.teams.find(t => t.id === channelId) ?? null;
  const channelSeats = data && channel ? data.agents.filter(a => a.teamId === channel.id) : [];
  /** The same rule the server applies, imported rather than restated: the UI must not name a lead a brief would not reach. */
  const briefLead = channel ? resolveLead(channelSeats, channel.leadAgentId) : null;
  /** Stored posts, plus the ones this brief has already landed before the board refresh arrives —
   * deduplicated by id, because the 5s poll can deliver a post the SSE frame already showed. */
  /** The exact stored notes the server recorded as used for a reply — the block is shown, not paraphrased. */
  const memoriesUsed = (metadata: Record<string, unknown> | undefined) => {
    const ids = (metadata?.memory as { ids?: string[] } | undefined)?.ids ?? [];
    return ids.map(id => (data?.memories ?? []).find(mm => mm.id === id)).filter((mm): mm is NonNullable<typeof mm> => Boolean(mm));
  };
  const channelFeed = (() => {
    if (!data || !channel) return [];
    const stored = data.messages.filter(m => m.teamId === channel.id);
    const known = new Set(stored.map(m => m.id));
    return [...stored, ...livePosts.filter(p => !known.has(p.id))];
  })();
  /** The ceiling the server will actually apply to this lead, so the bar never promises a summons it would refuse. */
  const leadCeiling = summonCeiling({ envMax: data?.limits.maxDelegations ?? 0, seatMaxTurns: briefLead?.capabilities?.maxTurns ?? null });
  const orgMemories = data && channel ? data.memories.filter(m => m.teamId === channel.id) : [];
  /** A note something newer supersedes stays listed, struck through, so a correction is visible as one. */
  const staleMemoryIds = new Set(orgMemories.map(m => m.supersedes).filter((id): id is string => !!id));
  const orgTriggers = data && channel ? data.triggers.filter(t => t.teamId === channel.id) : [];

  /** True once the server has stored the message being answered: the echo would be a duplicate. */
  const threadHasPending = hasStoredPending(activeTurn, (data?.messages ?? []).filter(m => m.agentId === activeSeatId && !m.teamId));

  const agent = data?.agents.find(a => a.id === agentId) ?? data?.agents[0];
  const thread = data && agent ? data.messages.filter(m => m.agentId === agent.id) : [];
  /** Spec 48 — memory proposals wait in the thread; a person saves or dismisses each. */
  const saveProposal = async (proposalId: string, teamId: string, p: { kind: string; text: string }) => {
    if (await act("saveMemory", { teamId, text: p.text, kind: p.kind }, "Saved to this organisation's memory")) await act("deleteProposalMessage", { messageId: proposalId });
  };
  const discardProposal = async (proposalId: string) => { if (await act("deleteProposalMessage", { messageId: proposalId })) setToast("Proposal dismissed — nothing was written."); };
  const byId = (id: string) => data?.agents.find(a => a.id === id);
  /** Which model a seat would really be answered by, in the seat's own words and the server's. */
  const profileOf = (providerName: string | undefined) => (!data || !providerName || providerName === "local"
    ? null
    : providerName === "auto" ? data.profiles.find(p => p.configured) ?? null : data.profiles.find(p => p.name === providerName) ?? null);
  const answering = profileOf(agent?.provider);
  const consoleSpec = localToolSpecs.find(t => t.id === consoleTool) ?? localToolSpecs[0];
  const briefReadiness = teamBriefReadiness(briefLead, data?.profiles ?? []);
  const leadAnswering = briefReadiness.profile;

  const pendingApprovals = data?.approvals.filter(a => a.status === "PENDING") ?? [];
  /** Only a message the gateway actually produced counts as a reply; a seeded greeting does not. */
  const lastReply = [...thread].reverse().find(m => m.role === "assistant" && m.kind !== "routine_proposal" && m.metadata?.provider);
  /** The board also returns hops that document an older reply, so a "today" label must say so. */
  const delegationsToday = (data?.delegations ?? []).filter(d => d.createdAt.slice(0, 10) === data?.scheduler.now.slice(0, 10));
  const lastMessageOf = (id: string) => (data?.messages ?? []).filter(m => m.agentId === id).pop();
  const messageCountOf = (id: string) => (data?.messages ?? []).filter(m => m.agentId === id).length;
  /** Posts in an organisation's channel — the count on the bench's channel entry. */
  const channelCountOf = (teamId: string) => (data?.messages ?? []).filter(m => m.teamId === teamId).length;
  const lastPostOf = (teamId: string) => (data?.messages ?? []).filter(m => m.teamId === teamId).pop();
  /** One hue per agent, carried on the element via custom properties; never a status colour. */
  const hueOf = (id: string | null | undefined) => hueVars(hueFor(id ?? undefined));
  const hue = hueOf(agent?.id);
  const mcpCount = (data?.agents ?? []).reduce((n, a) => n + (a.capabilities?.mcpServers?.length ?? 0), 0);
  /** The registry filter runs over exact server aggregates; nothing here is recomputed from a window. */
  const registryRows = useMemo(() => searchRegistry(data?.registry ?? [], registryQuery), [data, registryQuery]);

  /* ── the workbench computes: what each seat is doing, and what the server recorded ── */
  // Use the board’s observed server time, not a new and potentially skewed render clock.
  const nowMs = Date.parse(data?.scheduler.now ?? "");
  const dueRoutines = useMemo(() => (data?.routines ?? []).filter(r => r.enabled && r.nextRunAt && new Date(r.nextRunAt).getTime() <= nowMs), [data, nowMs]);
  const seatTone = useMemo(() => {
    const map = new Map<string, Tone>();
    if (!data) return map;
    const put = (id: string, tone: Tone) => {
      const order: Tone[] = ["fault", "waiting", "ran", "idle"];
      const cur = map.get(id);
      if (!cur || order.indexOf(tone) < order.indexOf(cur)) map.set(id, tone);
    };
    // Only the most recent recorded run paints the dot. A long-running record needs inspection;
    // it cannot prove that the executor is active or failed.
    const latestRun = new Map<string, Run>();
    for (const r of data.runs) {
      const cur = latestRun.get(r.agentId);
      if (!cur || r.startedAt > cur.startedAt) latestRun.set(r.agentId, r);
    }
    for (const r of latestRun.values()) {
      if (isSample(r)) continue;
      if (r.status === "RUNNING" || r.status === "QUEUED") put(r.agentId, r.longRunning ? "waiting" : "ran");
      else if (r.status === "WAITING_FOR_TOOL") put(r.agentId, "waiting");
      else if (["FAILED", "CANCELLED", "TIMED_OUT"].includes(r.status)) put(r.agentId, "fault");
    }
    for (const a of data.approvals) if (a.status === "PENDING" && !a.detail.startsWith("Sample approval")) put(a.agentId, "waiting");
    for (const rt of dueRoutines) put(rt.agentId, "waiting");
    return map;
  }, [data, dueRoutines]);
  /** Teams split into the ones with real reporting lines (a chart) and families (a flat roster). */
  const teamGroups = useMemo(() => {
    if (!data) return [];
    const hasLines = new Set(data.agents.filter(a => a.teamId && a.managerId).map(a => a.teamId as string));
    return data.teams
      .map(t => ({ team: t, charted: hasLines.has(t.id), members: data.agents.filter(a => a.teamId === t.id) }))
      .filter(g => g.members.length > 0);
  }, [data]);
  const unfiled = useMemo(() => (data?.agents ?? []).filter(a => !a.teamId), [data]);
  /** The selected seat's reporting line, in words, for the identity bar. `manager_id` is the source. */
  const reportsLine = (() => {
    if (!data || !agent?.managerId) return null;
    const manager = data.agents.find(a => a.id === agent.managerId);
    if (!manager) return null;
    const chain = [manager.name];
    let cursor = manager;
    while (cursor.managerId) {
      const up = data.agents.find(a => a.id === cursor.managerId);
      if (!up) break;
      chain.push(up.name);
      cursor = up;
    }
    return `reports to ${chain.join(" · ")}`;
  })();

  const openSeat = (id: string) => { setAgentId(id); setPane(null); setRail(false); setActivity(false); };

  /* Activity board rows: every one is a stored row (run, delegation, approval, event) or a live
   * SSE fact this client itself received. Nothing here is decorative. */
  const inFlight = (() => {
    const rows: { label: string; note?: string }[] = [];
    if (!activeTurn) return rows;
    const subject = activeTurn.origin.responder;
    if (consulting) rows.push({ label: `${consulting.from} is asking ${consulting.to}`, note: consulting.question });
    if (activeTurn.origin.kind === "team" && livePosts.length) rows.push({ label: `${livePosts.length} teammate post${livePosts.length === 1 ? "" : "s"} landed in ${activeTurn.origin.name}`, note: "each is stored with its own author, before the report is written" });
    if (stream) { const r = splitReasoning(stream); rows.push({ label: `${subject} is ${r.reasoning && !r.answer ? "reasoning" : "answering"}`, note: `${stream.length} chars received · saved when the reply completes` }); }
    else rows.push({ label: `${subject} is waiting on the model`, note: "the request was sent; nothing has arrived yet" });
    return rows;
  })();
  const waitingRows = (() => {
    if (!data) return [];
    return data.runs.filter(r => ["WAITING_FOR_TOOL", "QUEUED", "RUNNING"].includes(r.status)).map(r => ({
      run: r, tone: toneOf(r.status, isSample(r)) as Tone,
      note: r.status === "RUNNING" ? r.longRunning ? "long-running record: inspect steps and queue activity; age is not an outcome" : "recorded as running; no terminal outcome yet"
        : r.status === "WAITING_FOR_TOOL" ? r.routineId ? "the daily model budget was reached, so it waited instead of spending more" : "the daily model budget stopped this brief part-way"
        : "queued behind the worker",
    }));
  })();

  if (loading) return <div style={{ display: "grid", placeItems: "center", height: "100dvh" }}><span className="mark"><Sparkles size={15} /></span><p style={{ color: "var(--ink-2)", fontSize: 13, marginTop: 12 }}>Opening your workspace…</p></div>;
  if (!data && signInProviders !== null) return <main className="blank" style={{ margin: "clamp(16px, 6vw, 64px) auto", maxWidth: 480 }} aria-labelledby="signin-heading">
    <h1 id="signin-heading">Sign in to Arova</h1>
    {authNotice && <p role="alert">{authNotice}</p>}
    <p>{signInProviders.length ? "Sign in to open your workspace." : "Sign-in is required, but no provider is configured. Ask your administrator to enable a sign-in provider."}</p>
    {signInProviders.length > 0 && <div className="blank-actions">{signInProviders.map(p => <a key={p.name} className="primary" href={`/api/auth/start?provider=${encodeURIComponent(p.name)}`}>Sign in with {p.label}</a>)}</div>}
    {!signInProviders.length && <button className="ghost" onClick={() => { setLoading(true); void load(); }}>Check again</button>}
  </main>;
  if (!data) return <div className="blank" style={{ margin: 40 }}><h3>Arova could not open</h3><p>{toast ?? "The workspace did not load."}</p><button className="primary" onClick={load}>Try again</button></div>;

  const realRuns = data.runs.filter(r => !isSample(r));
  const upcoming = data.routines.filter(r => r.enabled && r.nextRunAt && new Date(r.nextRunAt).getTime() > nowMs).sort((x, y) => String(x.nextRunAt).localeCompare(String(y.nextRunAt))).slice(0, 5);
  const callsToday = data.limits.usage.reduce((n, u) => n + u.calls, 0);
  const realPending = pendingApprovals.filter(a => !a.detail.startsWith("Sample approval"));
  // The channel is reached from the bench, so the bench stays on screen while the channel is open.
  const section: Pane | "agents" = !pane || pane === "channel" ? "agents" : pane;
  const panelTitle = { overview: "Shortcuts", agents: "The bench", org: "Reporting lines", scheduler: "Routines", tools: "Surfaces", settings: "Workspace", research: "Projects" }[section];
  const agentMatch = (a: Agent) => (!filter || `${a.name} ${a.role}`.toLowerCase().includes(filter.toLowerCase())) && (agentTab === "all" || (agentTab === "active") === (a.status === "ACTIVE"));
  const activeTeam = data.teams.find(t => t.id === orgSel) ?? data.teams[0];
  const railItems: { id: Pane | "agents"; label: string; icon: LucideIcon; badge?: number }[] = [
    { id: "overview", label: "Overview", icon: LayoutDashboard, badge: data.overview.pendingApprovals },
    { id: "agents", label: "Agents", icon: Bot },
    { id: "org", label: "Organisation", icon: Network },
    { id: "research", label: "Research", icon: BookOpen },
    { id: "scheduler", label: "Automations", icon: CalendarDays },
    { id: "tools", label: "Integrations", icon: Compass },
    { id: "settings", label: "Settings", icon: Settings2 },
  ];
  /** The active section toggles its actual panel without resetting an open team thread. */
  const goSection = (id: Pane | "agents", opener: HTMLElement) => {
    if (section === id) {
      if (compactPanel) { if (rail) closeDrawer(); else openDrawer(opener); }
      else setPanelOpen(o => !o);
      return;
    }
    setPane(id === "agents" ? null : id);
    if (compactPanel) openDrawer(opener);
    else { setPanelOpen(true); setRail(false); }
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const content = draft.trim();
    if (!canCompose || dictating || !content || busy || turnRequest.current || agent?.status !== "ACTIVE" || !draftAddress) return;
    if (branchAttachmentsBlocked) {
      setToast("Re-asks cannot include attachments. Remove the files or send as a new message.");
      return;
    }
    const address = draftAddress;
    const submitted = activeDraft;
    updateDraftAt(address, emptyComposerDraft);
    if (!(await send(content, address))) updateDraftAt(address, current => recoverComposerDraft(current, submitted));
  };

  /** One printed line of provenance for the last real reply — the evidence margin's job, done inline. */
  const provenance = (() => {
    if (!lastReply) return null;
    const r = splitReasoning(lastReply.content);
    const fault = lastReply.kind === "provider_error";
    const model = lastReply.metadata?.model ? String(lastReply.metadata.model) : null;
    const provider = data.profiles.find(p => p.name === String(lastReply.metadata?.provider))?.label ?? (model ? "unknown provider" : "this app, no model called");
    const state = fault ? "not answered" : lastReply.metadata?.stopped ? "stopped by you" : lastReply.metadata?.stepLimit ? "tool-step cap" : lastReply.metadata?.truncated ? "budget reached" : !r.answer ? "reasoning only" : lastReply.metadata?.incomplete ? "partial" : "complete";
    return { r, fault, model, provider, state, saved: clock(lastReply.createdAt) };
  })();

  /* The Record stream: every row is one stored run, delegation, audit event, or approval.
   * Newest first; a row is clickable only where the click opens a real record or thread. */
  type RecordRow = { id: string; label: string; note: string; tone: Tone; sample?: boolean; state?: string; time: string; open?: () => void };
  const recordRows: RecordRow[] = [];
  {
    const seatNote = (id: string | null) => (id ? `${byId(id)?.name ?? "removed seat"} · ` : "");
    for (const r of data.runs) {
      const sample = isSample(r);
      const origin = r.initiator === "person" ? "" : `${r.initiator === "routine" ? "scheduled" : "trigger"} · `;
      recordRows.push({ id: `r${r.id}`, label: r.title, note: `${origin}${seatNote(r.agentId)}${humanStamps(r.summary.replace(/^Sample run: /, ""))}`, tone: toneOf(r.status, sample), sample, state: r.status, time: r.startedAt, open: () => { setDialog(r); } });
    }
    for (const d of delegationsToday) {
      const asked = byId(d.fromAgentId)?.name ?? "removed seat";
      const peer = byId(d.toAgentId)?.name ?? "removed seat";
      // A summons from a brief lives in the channel as its own post; a hop inside a seat's reply
      // lives in that thread. The row opens whichever of the two actually holds the answer.
      const post = d.messageId ? data.messages.find(m => m.id === d.messageId) : undefined;
      recordRows.push({ id: `d${d.id}`, label: `${asked} asked ${peer}`, note: d.question, tone: "idle", time: d.createdAt, open: () => { if (post?.teamId) openChannel(post.teamId); else openSeat(d.fromAgentId); } });
    }
    for (const e of data.events.filter(x => ["org.created", "org.briefed", "org.lead", "team.created", "run.cancelled", "run.interrupted", "approval.requested", "approval.withheld", "routine.created", "routine.fatigued", "trigger.created", "trigger.revoked", "memory.saved", "memory.distilled", "agent.created", "research.project.created", "research.source.added", "research.source.updated", "research.finding.saved"].includes(x.type))) {
      recordRows.push({ id: `e${e.id}`, label: e.type.replace(/\./g, " · ").replace(/_/g, " "), note: e.detail, tone: "idle", time: e.createdAt });
    }
    for (const a of data.approvals) {
      const sample = a.detail.startsWith("Sample approval");
      if (a.status === "PENDING" && !sample) continue; // already actionable under Needs attention
      const note = a.status === "EXPIRED" ? "expired without a decision" : ["APPROVED", "REJECTED"].includes(a.status) ? "your decision was recorded" : "no longer actionable";
      recordRows.push({ id: `a${a.id}`, label: a.title, note: sample ? "seeded sample request · nothing was asked by a model" : `${seatNote(a.agentId)}${note}`, tone: sample ? "idle" : toneOf(a.status), sample, state: sample ? undefined : a.status, time: a.createdAt });
    }
    recordRows.sort((x, y) => y.time.localeCompare(x.time));
  }

  return <ReadOnlyWorkspace.Provider value={writeBlocked}><ApprovalFocusBoundary scope={JSON.stringify([data.workspace.id, data.identity.signedIn?.role, pane, agentId, channelId, activity])} approvals={data.approvals}><div className={`workbench ${activity ? "show-activity" : ""} ${panelOpen ? "" : "panel-closed"} ${drawerVisible ? "mpanel" : ""}`} data-section={section} style={{ ["--sec" as string]: sectionColor(section) }}>
    <nav className="iconrail" aria-label="Sections">
      <button className="rail-logo" title={`Arova · ${data.workspace.name}`} onClick={() => { setPane("overview"); setPanelOpen(true); setRail(false); }}><Sparkles size={18} strokeWidth={2.2} /></button>
      <div className="rail-items">
        {railItems.map(item => <button key={item.id} className={`rail-btn ${section === item.id ? "on" : ""}`} style={{ ["--sec" as string]: sectionColor(item.id) }} title={item.label} aria-label={item.label} aria-current={section === item.id ? "page" : undefined} onClick={e => goSection(item.id, e.currentTarget)}>
          <item.icon size={19} strokeWidth={1.8} />
          <span className="rail-label">{item.label.split(" ")[0]}</span>
          {item.badge ? <i className="rail-badge">{item.badge}</i> : null}
        </button>)}
      </div>
      <div className="rail-foot">
        <button className={`rail-btn ${activity ? "on" : ""}`} title={activity ? "Hide the activity record" : "Show the activity record"} aria-label="Activity record" aria-pressed={activity} onClick={() => { setActivity(a => !a); setRail(false); }}><Activity size={18} strokeWidth={1.8} /></button>
        <button ref={panelToggleRef} className="rail-btn" title={panelVisible ? "Hide the section panel" : "Show the section panel"} aria-label="Toggle section panel" aria-controls="section-panel" aria-expanded={panelVisible} onClick={e => {
          if (compactPanel) { if (rail) closeDrawer(); else openDrawer(e.currentTarget); }
          else setPanelOpen(o => !o);
        }}>{panelVisible ? <PanelLeftClose size={18} strokeWidth={1.8} /> : <PanelLeftOpen size={18} strokeWidth={1.8} />}</button>
        <button className="rail-status" title={data.modelConfigured ? "A model is ready" : "No model key configured"} onClick={() => { setSettingsTab("models"); setPane("settings"); setPanelOpen(true); setRail(false); }}><span className={`pulse ${data.modelConfigured ? "on" : ""}`} /></button>
      </div>
    </nav>

    <aside id="section-panel" className={`sidepanel ${drawerVisible ? "open" : ""}`} aria-label={`${panelTitle} panel`} inert={!panelVisible || undefined}>
      <div className="sp-head">
        <div className="sp-title"><h2>{panelTitle}</h2></div>
        {(section === "agents" || section === "org" || section === "scheduler" || section === "research") && <button disabled={writeBlocked} className="sp-icon" title={section === "agents" ? "New agent" : section === "org" ? "New team" : section === "research" ? "New project" : "New routine"} aria-label="Create new" onClick={() => {
          if (section === "agents") setDialog("agent");
          else if (section === "org") setDialog("team");
          else if (section === "research") setDialog("research");
          else { setRoutineForm({ name: "", description: "", schedule: "Every day at 8:00 AM", agentId: agent?.id ?? "" }); setDialog("routine"); }
        }}><Plus size={16} /></button>}
        <button ref={panelCloseRef} className="sp-icon sp-collapse" title="Collapse panel" aria-label="Collapse panel" onClick={() => { if (compactPanel) closeDrawer(); else setPanelOpen(false); }}><PanelLeftClose size={15} /></button>
      </div>

      {section === "overview" && <div className="sp-scroll">
        <div className="sp-group">Quick actions</div>
        <button disabled={writeBlocked} className="sp-item" onClick={() => setDialog("agent")}><span className="sp-item-icon"><Bot size={16} /></span><span className="sp-item-main"><b>New agent</b><em>Add someone to the crew</em></span></button>
        <button disabled={writeBlocked} className="sp-item" onClick={() => setDialog("team")}><span className="sp-item-icon"><Network size={16} /></span><span className="sp-item-main"><b>New team</b><em>Group agents and reporting lines</em></span></button>
        <button disabled={writeBlocked} className="sp-item" onClick={() => { setRoutineForm({ name: "", description: "", schedule: "Every day at 8:00 AM", agentId: agent?.id ?? "" }); setDialog("routine"); }}><span className="sp-item-icon"><CalendarDays size={16} /></span><span className="sp-item-main"><b>New routine</b><em>Put work on a schedule</em></span></button>
        <button className="sp-item" onClick={() => { setActivity(true); setRail(false); }}><span className="sp-item-icon"><Activity size={16} /></span><span className="sp-item-main"><b>Activity feed</b><em>{realPending.length ? `${realPending.length} awaiting your review` : "Everything the server stored"}</em></span></button>
        <div className="sp-group">Workspace status</div>
        <div className="sp-card">
          <div className="sp-kv"><span>Model</span><span className={`chip ${data.modelConfigured ? "ran" : "idle"}`}><i />{data.modelConfigured ? "ready" : "no key"}</span></div>
          <div className="sp-kv"><span>Calls today</span><b className="mono">{callsToday}{data.limits.dailyModelCalls ? ` / ${data.limits.dailyModelCalls}` : ""}</b></div>
          <div className="sp-kv"><span>Agents</span><b className="mono">{data.agents.length}</b></div>
          <div className="sp-kv"><span>Teams</span><b className="mono">{data.teams.length}</b></div>
        </div>
      </div>}

      {section === "agents" && <>
        <Tabs value={agentTab} onChange={setAgentTab} items={[{ id: "all", label: "All", count: data.agents.length }, { id: "active", label: "Active", count: data.agents.filter(a => a.status === "ACTIVE").length }, { id: "paused", label: "Paused", count: data.agents.filter(a => a.status !== "ACTIVE").length }]} />
        <div className="sp-search"><input ref={searchRef} placeholder="Find an agent" value={filter} onChange={e => setFilter(e.target.value)} aria-label="Find an agent" /><kbd className="only-wide">{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd></div>
        <div className="sp-scroll">
          {teamGroups.map(g => {
            const members = g.members.filter(agentMatch);
            if (!members.length) return null;
            const roots = g.charted ? orgTree(g.members.map(a => ({ name: a.name, role: a.role, instructions: a.role, reportsTo: data.agents.find(b => b.id === a.managerId && b.teamId === g.team.id)?.name ?? null }))) : [];
            return <div className="bench-group" key={g.team.id}>
              <div className="group-label"><Network size={11} /><span>{g.team.name}</span><span className="group-count">{members.length}</span>
                <button type="button" className={`group-channel push ${pane === "channel" && channelId === g.team.id ? "on" : ""}`} onClick={() => openChannel(g.team.id)} title={`Open the ${g.team.name} channel`} aria-label={`Open the ${g.team.name} channel`}><MessageSquare size={11} /><span>{channelCountOf(g.team.id)}</span></button>
              </div>
              {g.charted
                ? roots.map(node => <SeatBranch key={node.name} node={node} depth={0} members={data.agents} current={agent?.id} toneOfSeat={id => seatTone.get(id) ?? "idle"} counts={messageCountOf} lastAt={lastMessageOf} visible={agentMatch} onOpen={openSeat} />)
                : members.map(a => <SeatNode key={a.id} selected={!pane && agent?.id === a.id} agent={a} secondary={a.role} dot={seatTone.get(a.id) ?? "idle"} count={messageCountOf(a.id)} lastAt={lastMessageOf(a.id)?.createdAt} onSelect={() => openSeat(a.id)} />)}
            </div>;
          })}
          {unfiled.filter(agentMatch).length > 0 && <div className="bench-group">
            <div className="group-label"><Users size={11} /><span>Bench</span><span className="group-count">{unfiled.filter(agentMatch).length}</span></div>
            {unfiled.filter(agentMatch).map(a => <SeatNode key={a.id} selected={!pane && agent?.id === a.id} agent={a} secondary={a.role} dot={seatTone.get(a.id) ?? "idle"} count={messageCountOf(a.id)} lastAt={lastMessageOf(a.id)?.createdAt} onSelect={() => openSeat(a.id)} />)}
          </div>}
          {!data.agents.some(agentMatch) && (data.agents.length
            ? <p className="bench-none">No agent matches that search or tab.</p>
            : <div className="bench-empty-sheet"><h3>No one here yet</h3><p>Add the first agent to start your crew.</p><button disabled={writeBlocked} className="primary" onClick={() => setDialog("agent")}><Plus size={14} />Add agent</button></div>)}
        </div>
      </>}

      {section === "org" && <>
        <Tabs value={orgTab} onChange={setOrgTab} items={[{ id: "teams", label: "Teams", count: data.teams.length }, { id: "bench", label: "Bench", count: unfiled.length }]} />
        <div className="sp-scroll">
          {orgTab === "teams" && <>
            {!data.teams.length && <div className="bench-empty-sheet"><h3>No teams yet</h3><p>Teams give agents shared context and reporting lines.</p><button disabled={writeBlocked} className="primary" onClick={() => setDialog("team")}><Plus size={14} />New team</button></div>}
            {data.teams.map(t => {
              const size = data.agents.filter(a => a.teamId === t.id).length;
              const lines = data.agents.filter(a => a.teamId === t.id && a.managerId).length;
              return <button key={t.id} className={`sp-item ${activeTeam?.id === t.id ? "on" : ""}`} onClick={() => { setOrgSel(t.id); setPane("org"); setRail(false); }}>
                <span className="sp-item-icon"><Network size={16} /></span>
                <span className="sp-item-main"><b>{t.name}</b><em>{size} seat{size === 1 ? "" : "s"} · {lines ? `${lines} reporting line${lines === 1 ? "" : "s"}` : "flat"}</em></span>
              </button>;
            })}
            {data.teams.length > 0 && <button disabled={writeBlocked} className="sp-item sp-item-add" onClick={() => setDialog("team")}><span className="sp-item-icon"><Plus size={16} /></span><span className="sp-item-main"><b>New team</b></span></button>}
          </>}
          {orgTab === "bench" && <>
            {!unfiled.length && <p className="bench-none">Everyone belongs to a team.</p>}
            {unfiled.map(a => <SeatNode key={a.id} selected={orgSel === a.id} agent={a} secondary={a.role} dot={seatTone.get(a.id) ?? "idle"} count={messageCountOf(a.id)} lastAt={lastMessageOf(a.id)?.createdAt} onSelect={() => { setOrgSel(a.id); setPane("org"); setRail(false); }} />)}
          </>}
        </div>
      </>}

      {section === "scheduler" && <div className="sp-scroll">
        <div className="sp-group">{autoTab === "routines" ? "Routines" : autoTab === "runs" ? "Runs" : autoTab === "evals" ? "Evals" : "Control room"}</div>
          {autoTab === "routines" && <>
            {!data.routines.length && <p className="bench-none">No routines yet. {writeBlocked ? "An operator can add one." : "Use + to add one."}</p>}
            {data.routines.map(r => <button key={r.id} className="sp-item" onClick={() => { setAutoTab("routines"); setPane("scheduler"); setRail(false); }}>
              <span className="sp-item-icon"><CalendarDays size={16} /></span>
              <span className="sp-item-main"><b>{r.name}</b><em>{byId(r.agentId)?.name ?? "Agent"} · {describeSchedule(r.schedule, r.timezone)}</em></span>
              <span className={`sp-dot ${r.enabled ? "ran" : ""}`} title={r.enabled ? "enabled" : "paused"} />
            </button>)}
          </>}
          {autoTab === "always-on" && <div className="sp-live">
            <span className={`sp-live-dot ${data.scheduler.headline}`} />
            <b>{data.scheduler.headline === "always-on" ? "Always on" : data.scheduler.headline === "degraded" ? "Went silent" : "Runs on open"}</b>
            <em>{data.scheduler.headline === "always-on" ? "Routines fire on time, with nobody in the app." : "Open the control room to see why and how to fix it."}</em>
            <button className="ghost" onClick={() => setPane("scheduler")}>Open control room</button>
          </div>}
          {autoTab === "runs" && <>
            {!data.runs.length && <p className="bench-none">No runs recorded yet.</p>}
            {data.runs.slice(0, 40).map(r => <button key={r.id} className="sp-item" onClick={() => { setAutoTab("runs"); setPane("scheduler"); setRail(false); setDialog(r); }}>
              <span className="sp-item-icon"><Activity size={16} /></span>
              <span className="sp-item-main"><b>{r.title}</b><em>{byId(r.agentId)?.name ?? "removed agent"} · {stamp(r.startedAt)}</em></span>
              <span className={`sp-dot ${toneOf(r.status, isSample(r))}`} title={isSample(r) ? "sample" : r.status.toLowerCase()} />
            </button>)}
          </>}
          {autoTab === "evals" && <>
            {!data.evals.tasks.length && <p className="bench-none">No eval tasks yet. Add one in the Evals tab.</p>}
            {data.evals.tasks.map(t => <button key={t.id} className="sp-item" onClick={() => { setAutoTab("evals"); setPane("scheduler"); setRail(false); }}>
              <span className="sp-item-icon"><Gauge size={16} /></span>
              <span className="sp-item-main"><b>{t.name}</b><em>{byId(t.agentId)?.name ?? "removed agent"} · {data.evals.results.filter(r => r.taskId === t.id).length} attempt(s)</em></span>
              <span className={`sp-dot ${data.evals.results.some(r => r.taskId === t.id && r.status === "FAIL") ? "fault" : data.evals.results.some(r => r.taskId === t.id && r.status === "PASS") ? "ran" : ""}`} />
            </button>)}
          </>}
        </div>}

      {section === "tools" && <div className="sp-scroll">
        {([
          { id: "connectors", label: "Connectors", note: "live integrations", icon: Compass, count: mcpCount + data.channels.length + data.slackConnections.length + data.triggers.length },
          { id: "local", label: "Local tools", note: "no key needed", icon: Zap, count: localToolSpecs.length },
          { id: "channels", label: "Channels", note: "delivery + inbound", icon: Webhook, count: data.channels.length },
          { id: "sandbox", label: "Sandbox", note: data.sandbox.provider === "wsl" ? "WSL · no network" : data.sandbox.provider === "local-os" ? "host runtime" : "not configured", icon: Cpu, count: data.sandboxes.length },
          { id: "mcp", label: "MCP servers", note: "configured per seat", icon: Link2, count: mcpCount },
          { id: "vault", label: "Credential vault", note: data.toolPolicy.credentialKeyConfigured ? "sealed at rest" : "no seal key", icon: ShieldCheck, count: data.credentials.length },
          { id: "skills", label: "Skills", note: "versioned workflows", icon: BookOpen, count: data.skills.length },
        ] as const).map(item => <button key={item.id} className={`sp-item ${toolsTab === item.id ? "on" : ""}`} aria-current={toolsTab === item.id ? "page" : undefined} onClick={() => { setToolsTab(item.id); setPane("tools"); setRail(false); }}>
          <span className="sp-item-icon"><item.icon size={16} /></span>
          <span className="sp-item-main"><b>{item.label}</b><em>{item.note}</em></span>
          {item.count > 0 && <span className="sp-count">{item.count}</span>}
        </button>)}
        <div className="sp-group">The rule</div>
        <p className="sp-note">Nothing is shown as connected until a credential exists on the server. Per-seat grants live in Agent › Capabilities.</p>
      </div>}

      {section === "research" && <div className="sp-scroll">
        <div className="sp-group">Projects</div>
        {data.research.projects.map(p => <button key={p.id} className={`sp-item ${researchId === p.id ? "on" : ""}`} onClick={() => { setResearchId(p.id); setPane("research"); setRail(false); }}>
          <span className="sp-item-icon"><BookOpen size={16} /></span>
          <span className="sp-item-main"><b>{p.name}</b><em>{p.status === "ARCHIVED" ? "archived · " : ""}{p.sourceCount} source{p.sourceCount === 1 ? "" : "s"} · {p.findingCount} finding{p.findingCount === 1 ? "" : "s"}</em></span>
          {p.sourceCount > 0 && <span className="sp-count">{p.sourceCount}</span>}
        </button>)}
        {!data.research.projects.length && <p className="sp-note">A project is a question, the sources behind it, and the findings that cite them.</p>}
        <div className="sp-group">The rule</div>
        <p className="sp-note">A source is fetched through the same https-only policy as the model&apos;s web tool, or pasted with its excerpt. Collecting and citing calls no model.</p>
      </div>}

      {section === "settings" && <div className="sp-scroll">
        <div className="sp-group">Preferences</div>
        {([
          { id: "workspace", label: "Workspace", note: "Name and time zone", icon: Building2 },
          { id: "models", label: "Models & usage", note: "Providers and today’s calls", icon: Cpu },
          { id: "registry", label: "Agent registry", note: "Who exists and what they can do", icon: ShieldCheck },
          { id: "limits", label: "Deployment limits", note: "What cannot run here", icon: Gauge },
        ] as const).map(s => <button key={s.id} className={`sp-item ${settingsTab === s.id ? "on" : ""}`} onClick={() => { setSettingsTab(s.id); setPane("settings"); setRail(false); }}><span className="sp-item-icon"><s.icon size={16} /></span><span className="sp-item-main"><b>{s.label}</b><em>{s.note}</em></span></button>)}
      </div>}
    </aside>

    {drawerVisible && <button type="button" className="mobile-panel-scrim" aria-label="Close section panel" onClick={closeDrawer} />}

    <main ref={sheetRef} tabIndex={-1} className="sheet" inert={drawerVisible || undefined}>
      <header className="sheet-bar">
        <button className="icon-btn only-mobile" onClick={e => openDrawer(e.currentTarget, true)} aria-label="Open the section menu" aria-controls="section-panel" aria-expanded={drawerVisible}><Menu size={17} /></button>
        {pane === "channel" && channel ? <>
          <button className="icon-btn only-narrow" onClick={() => setPane(null)} aria-label="Back to the seat thread"><ArrowLeft size={16} /></button>
          <div className="ident" style={hueOf(briefLead?.id)}>
            <span className="ident-tile"><Network size={17} /></span>
            <div className="ident-main">
              <h1>{channel.name}</h1>
              <p className="ident-role">{channelSeats.length} seat{channelSeats.length === 1 ? "" : "s"} · {briefLead ? `led by ${briefLead.name}` : "no seat to brief yet"}</p>
            </div>
          </div>
          <div className="facts channel-facts">
            <span className="fact mono" title="posts stored for this organisation">{channelFeed.length} post{channelFeed.length === 1 ? "" : "s"}</span>
            <span className="fact" title={`The server allows ${data.limits.maxDelegations} hop(s) per reply and ${briefLead?.name ?? "the lead"} is allowed ${briefLead?.capabilities?.maxTurns ?? "its default"} turns, so a brief pulls in at most ${leadCeiling} teammate(s).`}>{leadCeiling === 0 ? "summons off" : <>≤{leadCeiling} summons<small>/brief</small></>}</span>
            {briefLead && <span className="fact" title={briefReadiness.reason ?? "The selected lead's model is configured; connectivity is not tested here."}>{briefReadiness.ready ? <><b>{briefReadiness.profile.label}</b><s>{briefReadiness.profile.model}</s></> : <>brief unavailable</>}</span>}
          </div>
          <div className="push" />
          <button className="ghost only-narrow" onClick={() => setActivity(true)}><Activity size={15} />Activity</button>
          <button className="ghost" onClick={() => { setOrgSel(channel.id); setPane("org"); }}><SlidersHorizontal size={15} /><span className="only-wide">Organisation</span></button>
        </> : pane ? <>
          {pane !== "overview" && <button className="icon-btn only-narrow" onClick={() => setPane("overview")} aria-label="Back to overview"><ArrowLeft size={16} /></button>}
          <div className="page-heading"><h1>{pane === "overview" ? "Overview" : pane === "org" ? "Organisation" : pane === "scheduler" ? "Automations" : pane === "tools" ? "Integrations" : pane === "research" ? "Research" : "Settings"}</h1></div>
          <div className="push" />
          {pane !== "overview" && <button className="ghost only-narrow" onClick={() => setActivity(true)}><Activity size={15} />Activity</button>}
          {pane === "overview" && <><span className="header-date">{new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</span><button className="ghost only-narrow" onClick={() => setActivity(true)}><Activity size={15} />Activity</button><button disabled={writeBlocked} className="header-create" onClick={() => setDialog("agent")}><Plus size={16} /> New agent</button></>}
        </> : agent && <>
          <div className="ident" style={hue}>
            <span className="ident-tile"><FaceIcon agent={agent} size={17} /></span>
            <div className="ident-main">
              <h1>{agent.name}</h1>
              <p className="ident-role">{agent.role}{reportsLine ? ` · ${reportsLine}` : ""}</p>
            </div>
          </div>
          <div className="facts">
            <span className={`fact ${agent.status === "ACTIVE" ? "live" : ""}`}><i className="fact-dot" />{agent.status === "ACTIVE" ? "active" : "paused"}</span>
            <span className="fact" title={data.limits.maxDelegations === 0 ? "delegation is switched off on this server" : `up to ${data.limits.maxDelegations} peer hop per answer`}>{answering ? <><b>{answering.label}</b><s>{answering.model}</s></> : <>local replies only</>}</span>
            <span className="fact mono" title="messages stored for this seat">{thread.length} msg</span>
          </div>
          <div className="push" />
          <button className="ghost only-narrow" onClick={() => setActivity(true)}><Activity size={15} />Activity</button>
          <button className="ghost" onClick={() => setSettingsFor(agent.id)}><SlidersHorizontal size={15} />Agent</button>
          <button disabled={writeBlocked} className="ghost" onClick={() => { setRoutineForm({ name: "", description: "", schedule: "Every day at 8:00 AM", agentId: agent.id }); setDialog("routine"); }}><CalendarDays size={15} />Routine</button>
        </>}
        {!pane && !agent && <div className="page-heading"><h1>Agents</h1></div>}
      </header>

      {writeBlocked && <p className="hint" role="note">Read-only workspace. You can browse and export available records. Ask the owner for operator access to make changes.</p>}
      {otherTurn && <div className="turn-notice">
        <span role="status">{otherTurn.origin.kind === "team" ? "A brief" : "A reply"} is running in <b>{otherTurn.origin.name}</b>.{draftAddress ? " You can draft here while it finishes." : ""}</span>
        <button className="ghost" type="button" onClick={() => {
          if (otherTurn.origin.kind === "team") openChannel(otherTurn.origin.id);
          else openSeat(otherTurn.origin.id);
          sheetRef.current?.focus({ preventScroll: true });
        }}>Return to {otherTurn.origin.kind === "team" ? "brief" : "reply"}<ArrowRight size={14} /></button>
      </div>}

      <div className="sheet-body" ref={bodyRef}>
        {!pane && !agent && <div className="pane"><section className="blank" aria-labelledby="empty-bench-title">
          <h2 id="empty-bench-title">{writeBlocked ? "No agents in this workspace yet" : "Your first agent starts here"}</h2>
          <p>{writeBlocked ? "An owner or operator can create an agent. Its conversation will appear here." : "Create an agent with a name and a role, then open its conversation to get started."}</p>
          <div className="blank-actions"><button disabled={writeBlocked} className="primary" onClick={() => setDialog("agent")}><Plus size={15} />Create your first agent</button><button className="ghost" onClick={() => setPane("overview")}>Overview</button></div>
        </section></div>}
        {pane === "overview" && <div className="overview-page">
          <div className="overview-content">
            {!writeBlocked && !data.agents.length && <section className="welcome" aria-labelledby="welcome-h">
              <h2 id="welcome-h">Hire your first AI teammate</h2>
              <p>Give an agent a name and a job, talk to it, then put it on a schedule so the work happens while you are away.</p>
              <ol className="welcome-steps">
                <li><button disabled={writeBlocked} onClick={() => setDialog("agent")}><b>1</b><span><strong>Create an agent</strong>Name it, describe its role, pick a model.</span></button></li>
                <li><button onClick={() => { setAutoTab("routines"); setPane("scheduler"); }}><b>2</b><span><strong>Add a time trigger</strong>Daily, weekdays, weekly or every few minutes.</span></button></li>
                <li><button onClick={() => { setAutoTab("always-on"); setPane("scheduler"); }}><b>3</b><span><strong>Keep it running 24/7</strong>See live whether the scheduler is ticking.</span></button></li>
              </ol>
              <div className="welcome-actions"><button disabled={writeBlocked} className="primary" onClick={() => setDialog("agent")}><Plus size={15} />Create your first agent</button></div>
            </section>}
            <div className="overview-section-head"><div><h2>Workspace pulse</h2></div><span className="section-aside"><span className="pulse on" /> Live from your workspace</span></div>
            <div className="pulse-strip">
              <span><b>{data.overview.activeAgents}</b> of {data.agents.length} seats active</span>
              <span><b>{data.overview.enabledRoutines}</b> automation{data.overview.enabledRoutines === 1 ? "" : "s"} on schedule</span>
              <span><b>{data.overview.completedRuns}</b> run{data.overview.completedRuns === 1 ? "" : "s"} completed <span className="muted">· real rows, not samples</span></span>
              <span><b>{data.overview.pendingApprovals}</b> waiting on you</span>
              <button className="pulse-sched" onClick={() => { setAutoTab("always-on"); setPane("scheduler"); }} title="Open the 24/7 control room"><span className={`pulse ${data.scheduler.headline === "always-on" ? "on" : ""}`} />scheduler <b className={data.scheduler.headline}>{data.scheduler.headline === "always-on" ? "live" : data.scheduler.headline === "degraded" ? "silent" : "on open"}</b></button>
              <span className="push mono">{callsToday} of {data.limits.dailyModelCalls || "no"} model calls today</span>
            </div>
            <div className="overview-section-head agent-heading"><div><h2>Meet your agents <span className="subtle-count">{data.agents.length}</span></h2></div><button disabled={writeBlocked} className="section-action" onClick={() => setDialog("agent")}>Add an agent <Plus size={16} /></button></div>
            <div className="agent-grid">{data.agents.map((a) => <button className="agent-card" key={a.id} onClick={() => openSeat(a.id)} style={hueOf(a.id)}><span className="agent-card-top"><span className="agent-avatar"><FaceIcon agent={a} size={23} /></span><ArrowUpRight size={17} className="agent-go" /></span><span className="agent-card-name">{a.name}</span><span className="agent-card-role">{a.role}</span><span className="agent-card-divider"/><span className="agent-card-bottom"><span><span className={`agent-live ${a.status !== "ACTIVE" ? "paused" : ""}`} />{a.status === "ACTIVE" ? "Available" : "Paused"}</span><span>{messageCountOf(a.id)} message{messageCountOf(a.id) === 1 ? "" : "s"}</span></span></button>)}<button disabled={writeBlocked} className="agent-card agent-card-add" onClick={() => setDialog("agent")}><span className="agent-add-icon"><Plus size={25} strokeWidth={1.4} /></span><span className="agent-card-name">Make room for more</span><span className="agent-card-role">Build an agent for any kind of work.</span><span className="agent-add-bottom">Create agent <ArrowRight size={16} /></span></button></div>
          </div>
          <aside className="overview-aside" aria-label="Schedule and recent work">
            <section className="ov-card">
              <div className="ov-head"><h3>Up next</h3><button onClick={() => { setAutoTab("routines"); setPane("scheduler"); }}>All routines</button></div>
              {upcoming.length ? upcoming.map(r => <button className="ov-row" key={r.id} onClick={() => { setAutoTab("routines"); setPane("scheduler"); }}>
                <b>{r.name}</b><span>{byId(r.agentId)?.name ?? "removed seat"} · {dayLabel(r.nextRunAt!)} {clock(r.nextRunAt!)}</span>
              </button>) : <p className="ov-none">No routine is scheduled. Nothing runs while you are away.</p>}
            </section>
            <section className="ov-card">
              <div className="ov-head"><h3>Recent work</h3><button onClick={() => { setAutoTab("runs"); setPane("scheduler"); }}>All runs</button></div>
              {data.runs.length ? data.runs.slice(0, 4).map(r => <button className="ov-row" key={r.id} onClick={() => setDialog(r)}>
                <b>{r.title}</b><span>{byId(r.agentId)?.name ?? "removed seat"} · {stamp(r.startedAt)} · {r.status.toLowerCase()}</span>
              </button>) : <p className="ov-none">No run recorded yet. Only stored rows appear here.</p>}
            </section>
          </aside>
        </div>}
        {pane === "channel" && channel && <>
          <div className="channel-head">
            <p className="channel-brief">{channel.brief || "No brief was written when this organisation was founded."}</p>
            {channelSeats.length
              ? <div className="channel-seats">{channelSeats.map(a => <button type="button" key={a.id} className={`seat-chip ${briefLead?.id === a.id ? "on" : ""}`} style={hueOf(a.id)} onClick={() => openSeat(a.id)} title={`Open ${a.name}'s own thread`}>
                <FaceIcon agent={a} size={13} /><span>{a.name}</span>
                {briefLead?.id === a.id && <em>lead</em>}
                <i className={`sp-dot ${seatTone.get(a.id) ?? "idle"}`} />
              </button>)}</div>
              : <p className="bench-none">This organisation has no seats, so a brief has nowhere to go.</p>}
          </div>
          <div className="memory-bar">
            <button type="button" className={`ghost ${memoryOpen ? "on" : ""}`} onClick={() => setMemoryOpen(o => !o)} aria-expanded={memoryOpen}><Brain size={14} />Memory<span className="mono">{orgMemories.length}</span></button>
            <button type="button" className={`ghost ${triggerOpen ? "on" : ""}`} onClick={() => setTriggerOpen(o => !o)} aria-expanded={triggerOpen}><Webhook size={14} />Trigger<span className="mono">{orgTriggers.length}</span></button>
            <span className="push" />
            {(memoryOpen || triggerOpen) && <span className="memory-scope mono">scoped to {channel.name}</span>}
          </div>
          {memoryOpen && <div className="memory-panel">
            <form className="memory-add" onSubmit={async e => {
              e.preventDefault();
              const submitted = memoryDraft, address = memoryAddress;
              const text = submitted.text.trim();
              if (!text || busy || !address) return;
              if (await act("saveMemory", { teamId: channel.id, text, kind: submitted.kind }, "This organisation will remember it")) updateMemoryAt(address, current => acknowledgeMemoryDraft(current, submitted));
            }}>
              <select disabled={writeBlocked} aria-label="Kind of memory" value={memoryDraft.kind} onChange={e => { const kind = e.target.value as MemoryKind; setMemoryDraft(current => ({ ...current, kind })); }}>
                <option value="decision">decision</option><option value="note">note</option><option value="glossary">glossary</option>
              </select>
              <input disabled={writeBlocked} aria-label="What to remember" value={memoryDraft.text} maxLength={240} placeholder="What should this org remember next time?" onChange={e => { const text = e.target.value; setMemoryDraft(current => ({ ...current, text })); }} />
              <button className="primary" type="submit" disabled={writeBlocked || (busy || !memoryDraft.text.trim())}><Plus size={13} />Remember</button>
            </form>
            <button className="ghost" type="button" disabled={writeBlocked || busy} onClick={async () => {
              const address = memoryAddress;
              if (!address) return;
              const r = await act("distilMemory", { teamId: channel.id }, "Read each proposal before saving it");
              if (r && Array.isArray(r.candidates)) updateMemoryAt(address, current => ({ ...current, proposals: r.candidates as MemoryProposal[] }));
            }}><Sparkles size={13} />Distil from the channel<span className="mono">1 call</span></button>
            {proposals.length > 0 && <div className="memory-propose">
              <p className="hint">Proposed from the last posts. Nothing is remembered until you save it — a sentence nobody has read is a rumour.</p>
              {proposals.map((p, i) => <div className="memory-row propose" key={`${p.text}-${i}`}>
                <span className="memory-kind" data-kind={p.kind}>{p.kind}</span>
                <span className="memory-main"><b>{p.text}</b></span>
                <button className="ghost" type="button" disabled={writeBlocked || busy} onClick={async () => {
                  const address = memoryAddress, submitted = proposals;
                  if (!address) return;
                  if (await act("saveMemory", { teamId: channel.id, text: p.text, kind: p.kind }, "Saved to this organisation's memory")) updateMemoryAt(address, current => acknowledgeMemoryProposal(current, submitted, i));
                }}><Check size={13} />Save</button>
              </div>)}
            </div>}
            {!orgMemories.length && <p className="bench-none">Nothing recorded yet. What is saved here is shown only to seats inside {channel.name}, and never to another organisation.</p>}
            {orgMemories.map(m => <div className={`memory-row ${m.pinned ? "pinned" : ""} ${staleMemoryIds.has(m.id) ? "stale" : ""}`} key={m.id}>
              <span className="memory-kind" data-kind={m.kind}>{m.kind}</span>
              <span className="memory-main">
                {memoryEdit?.id === m.id
                  ? <span className="memory-editrow">
                    <input disabled={writeBlocked} autoFocus aria-label="Rewrite this note" value={memoryEdit.text} maxLength={1200} onChange={e => setMemoryEdit({ id: m.id, text: e.target.value })} onKeyDown={e => { if (e.key === "Escape") setMemoryEdit(null); }} />
                    <button className="primary" type="button" disabled={writeBlocked || (busy || memoryEdit.text.trim().length < 3)} onClick={async () => {
                      const address = memoryAddress, submitted = memoryEdit;
                      if (!address) return;
                      if (await act("updateMemory", { memoryId: m.id, text: submitted.text.trim() }, "Rewritten")) updateMemoryAt(address, current => acknowledgeMemoryEdit(current, submitted));
                    }}><Check size={13} />Save</button>
                    <button className="ghost" type="button" onClick={() => setMemoryEdit(null)}>Cancel</button>
                  </span>
                  : <b>{m.text}</b>}
                <em>{m.agentId ? byId(m.agentId)?.name ?? "a removed seat" : "you"} · {stamp(m.createdAt)} · used {m.hits} {m.hits === 1 ? "time" : "times"}{m.lastUsedAt ? ` (${ago(m.lastUsedAt)})` : " · never"}{m.sourceIds.length ? <> · <button type="button" className="mem-src" title="Jump to the posts this was distilled from" onClick={() => { const el = m.sourceIds.map(id => document.getElementById(`post-${id}`)).find(Boolean); const box = bodyRef.current; if (el && box) box.scrollTop = el.offsetTop - box.offsetTop - 16; }}>from {m.sourceIds.length} post(s)</button></> : ""}{staleMemoryIds.has(m.id) ? " · superseded" : ""}</em>
              </span>
              {memoryEdit?.id !== m.id && <>
                <button className="icon-btn" type="button" title="Rewrite this note" disabled={writeBlocked || busy} onClick={() => setMemoryEdit({ id: m.id, text: m.text })}><Pencil size={14} /></button>
                <button className="icon-btn" type="button" title={m.pinned ? "Unpin this note" : "Pin: always offered, whatever the question"} disabled={writeBlocked || busy} onClick={() => void act("updateMemory", { memoryId: m.id, pinned: !m.pinned }, m.pinned ? "Unpinned" : "Pinned first")}>{m.pinned ? <PinOff size={14} /> : <Pin size={14} />}</button>
                <button className="icon-btn" type="button" title="Forget this note" disabled={writeBlocked || busy} onClick={() => void act("deleteMemory", { memoryId: m.id }, "Forgotten")}><Trash2 size={14} /></button>
              </>}
            </div>)}
          </div>}
          {triggerOpen && <div className="memory-panel">
            <p className="hint">Something outside this app can brief {channel.name} by posting to it. The call enqueues a durable job and answers 202 (spec 30); the worker claims it and the report lands in this channel — a crashed server cannot lose the ask.</p>
            <form className="memory-add" onSubmit={async e => {
              e.preventDefault();
              const submitted = triggerLabel, label = submitted.trim(), ticket = newRevealTicket(triggerRevealContext);
              if (label.length < 2 || busy || !ticket) return;
              setTriggerPanel(current => ({ ...current, reveal: beginSecretReveal(current.reveal, ticket) }));
              const r = await act("createTrigger", { teamId: channel.id, label }, "Trigger created");
              setTriggerPanel(current => {
                const reveal = completeSecretReveal(current.reveal, ticket, r?.triggerId && r?.token ? { id: String(r.triggerId), token: String(r.token) } : undefined);
                return reveal === current.reveal ? current : { ...current, reveal, label: r && current.label === submitted ? "" : current.label };
              });
            }}>
              <input disabled={writeBlocked} aria-label="Trigger name" value={triggerLabel} maxLength={60} placeholder="Name it (e.g. nightly build report)" onChange={e => setTriggerLabel(e.target.value)} />
              <button className="primary" type="submit" disabled={writeBlocked || (busy || !triggerRevealContext || triggerLabel.trim().length < 2)}><Plus size={13} />Create trigger</button>
            </form>
            {!orgTriggers.length && <p className="bench-none">No trigger is wired to this organisation.</p>}
            {triggerCreated && orgTriggers.some(t => t.id === triggerCreated.id) && <div className="memory-add">
              <span className="hint">Copy the credential now. Hiding it or leaving this panel discards this one-time display.</span>
              <button className="ghost" type="button" onClick={e => {
                e.currentTarget.closest(".memory-panel")?.querySelector<HTMLInputElement>('input[aria-label="Trigger name"]')?.focus({ preventScroll: true });
                setTriggerPanel(current => ({ ...current, reveal: hideSecretReveal(current.reveal, triggerRevealContext) }));
              }}>Hide token</button>
            </div>}
            {orgTriggers.map(t => {
              // Spec 38 — the raw token exists only at creation; the board carries a digest and a preview.
              const fresh = triggerCreated?.id === t.id;
              const line = `curl -X POST ${origin || "https://this-server"}/api/trigger -H "Authorization: Bearer ${fresh ? triggerCreated!.token : "<token>"}" -H "content-type: application/json" -d '{"text":"what to work on"}'`;
              return <div className="memory-row" key={t.id}>
                <span className="memory-kind">POST</span>
                <span className="memory-main"><b className="call-line">{line}</b><em>{t.label} · {t.tokenPreview ?? "token sealed"} · fired {t.hits} {t.hits === 1 ? "time" : "times"}{t.lastFiredAt ? ` (${ago(t.lastFiredAt)})` : " · never"} · one organisation only · 60s cooldown · enqueues a durable job, answers 202</em></span>
                {fresh && <CopyBtn text={triggerCreated!.token} label="Copy token" />}
                <CopyBtn text={line} label="Copy" />
                <button className="icon-btn" type="button" title="Revoke this trigger" disabled={writeBlocked || busy} onClick={() => void act("revokeTrigger", { triggerId: t.id }, "Trigger revoked")}><Trash2 size={14} /></button>
              </div>;
            })}
          </div>}
          {!channelFeed.length && channelSeats.length > 0 && <div className="thread-empty">
            <span className="entry-face" style={hueOf(briefLead?.id)}><Network size={15} /></span>
            <h2>Nothing has been briefed here yet</h2>
            <p>{briefReadiness.ready ? <>Say what you want done. {briefLead?.name ?? "The lead"} answers as the organisation: any teammate it pulls in posts its own answer in this channel, and the report names those posts.</> : briefLead ? "Draft what you want done below; the lead must be ready before the brief can be sent." : briefReadiness.reason}</p>
          </div>}
          <ConversationSearch key={`${composerActionKey}:${channel.id}:history`} workspaceId={data.workspace.id} kind="team" subjectId={channel.id} />
          <div className="thread channel">
            {data.olderMessages && <button className="ghost load-earlier" type="button" disabled={earlierBusy} onClick={() => void loadEarlier()}><ArrowDown size={13} />{earlierBusy ? "Loading…" : "Load earlier history"}</button>}
            {channelFeed.map((m, i) => {
              const attachmentNotice = attachmentOmissionNotice(m.metadata);
              const authorId = m.metadata?.authoredBy ? String(m.metadata.authoredBy) : null;
              const author = authorId ? byId(authorId) : null;
              const human = m.role === "user";
              const question = m.metadata?.question ? String(m.metadata.question) : "";
              const askedBy = m.metadata?.askedBy ? String(m.metadata.askedBy) : "the lead";
              const model = m.metadata?.model ? String(m.metadata.model) : null;
              const runId = m.metadata?.runId ? String(m.metadata.runId) : "";
              const run = runId ? data.runs.find(r => r.id === runId) : undefined;
              const state = m.kind === "budget_stop" ? "stopped at the budget" : m.kind === "channel_gap" ? "no answer" : m.metadata?.stopped ? "stopped by you" : m.metadata?.stepLimit ? "tool-step cap" : m.metadata?.truncated ? "budget reached" : m.metadata?.incomplete ? "partial" : m.kind === "provider_error" ? "not answered" : "";
              // The same split the seat thread makes: a thing that failed is a fault, a thing the
              // server refused to spend more on is only waiting.
              const bad = m.kind === "provider_error" || m.kind === "channel_gap";
              const kind = m.kind === "channel_summary" ? "report" : m.kind === "channel_post" ? "teammate post" : m.kind === "channel_memory" ? "memory" : m.kind === "channel_opened" || m.kind === "channel_lead" || m.kind === "channel_seat" ? "notice" : "";
              const r = splitReasoning(m.content);
              return <div key={m.id} id={`post-${m.id}`}>
                {(i === 0 || dayLabel(channelFeed[i - 1].createdAt) !== dayLabel(m.createdAt)) && <div className="rule-day"><span>{dayLabel(m.createdAt)}</span><i /></div>}
                <div className={`entry ${human ? "entry-user" : "entry-assistant"} ${bad ? "entry-fault" : ""}`} style={human ? undefined : hueOf(authorId)}>
                  <span className="entry-face">{human ? <User size={15} /> : author ? <FaceIcon agent={author} /> : <Network size={15} />}</span>
                  <div className="entry-main">
                    <div className="entry-head">
                      <strong>{human ? `You briefed ${briefLead?.name ?? "the lead"}` : author?.name ?? String(m.metadata?.authoredByName ?? channel.name)}</strong>
                      <time>{clock(m.createdAt)}</time>
                      {kind ? <span className="tag">{kind}</span> : null}
                      {state ? <span className="tag" style={{ color: bad ? "var(--fault)" : "var(--waiting)" }}>{state}</span> : null}
                      <span className="entry-tools">{!human && <CopyBtn text={m.content} label="Copy" />}</span>
                    </div>
                    {question && <div className="consult"><div className="consult-head"><ArrowDownLeft size={13} /><span><b>{askedBy}</b> asked{author ? <> <b>{author.name}</b></> : null}</span></div><p className="consult-q">{question}</p></div>}
                    <ReasoningFold text={m.content} model={model ?? undefined} truncated={Boolean(m.metadata?.truncated)} />
                    <div className="entry-text">{r.answer || state ? <RichText text={r.answer} /> : <span className="muted">This post carries no answer text.</span>}</div>
                    {attachmentNotice && <p className="hint" role="note">{attachmentNotice}</p>}
                    {(model || run || memoriesUsed(m.metadata).length > 0) && <div className="post-foot mono">
                      {model && <span>{model} · {r.answer.length} chars{r.reasoning ? ` · ${r.reasoning.length} reasoning` : ""} · {est(r.answer)} tokens (est.){memoryNote(m.metadata)}</span>}
                      {memoriesUsed(m.metadata).length > 0 && <details className="mem-used"><summary>what it was given</summary>{memoriesUsed(m.metadata).map(n => <p key={n.id}><b>{n.kind}</b> · {n.text}</p>)}</details>}
                      {run && <button className="ghost push" type="button" onClick={() => setDialog(run)}><Gauge size={13} />Run steps</button>}
                    </div>}
                  </div>
                </div>
              </div>;
            })}

            {pending && !hasStoredPending(activeTurn, channelFeed) && <div className="entry entry-user"><span className="entry-face"><User size={15} /></span><div className="entry-main"><div className="entry-head"><strong>You briefed {briefLead?.name}</strong><time>now</time></div><div className="entry-text">{pending}</div></div></div>}
            {activeTurn && briefLead && (() => {
              const live = splitReasoning(stream);
              const run = liveRunId ? data.runs.find(x => x.id === liveRunId) : undefined;
              return <div className="entry entry-assistant entry-live" style={hueOf(briefLead.id)}>
                <span className="entry-face"><FaceIcon agent={briefLead} /></span>
                <div className="entry-main">
                  <div className="entry-head">
                    <strong>{briefLead.name}</strong>
                    <time>live</time>
                    <span className="tag">{consulting ? `asking ${consulting.to}` : live.answer || live.reasoning ? "writing the report" : "thinking"}</span>
                    <span className="entry-tools">
                      {run && <button className="ghost" type="button" onClick={() => setDialog(run)}><Gauge size={13} />Run steps</button>}
                      <button className="stop-btn" type="button" onClick={stopFromEntry} title="Stop the brief; every post that has already landed is kept"><Square size={11} fill="currentColor" />Stop</button>
                    </span>
                  </div>
                  {consulting && <div className="consult"><div className="consult-head"><ArrowDownLeft size={13} /><span><b>{consulting.from}</b> is asking <b>{consulting.to}</b></span></div><p className="consult-q">{consulting.question}</p></div>}
                  <ReasoningFold text={stream} model={leadAnswering?.model} streaming />
                  <div className="entry-text">{live.answer || (consulting || live.reasoning ? "" : "Waiting for the model…")}{stream ? <span className="caret" /> : null}</div>
                </div>
              </div>;
            })()}
          </div>
        </>}

        {!pane && agent && <ConversationSearch key={`${composerActionKey}:${agent.id}:history`} workspaceId={data.workspace.id} kind="seat" subjectId={agent.id} />}
        {!pane && agent && <div className="thread">
          {!thread.length && <div className="thread-empty">
            <span className="entry-face" style={hue}><FaceIcon agent={agent} /></span>
            <h2>No conversation here yet</h2>
            <p>{agent.name} is {answering ? `on ${answering.label} · ${answering.model}` : "running without a model key"}. Ask something below and the reply is written to this workspace.</p>
          </div>}
          {data.olderMessages && <button className="ghost load-earlier" type="button" disabled={earlierBusy} onClick={() => void loadEarlier()}><ArrowDown size={13} />{earlierBusy ? "Loading…" : "Load earlier history"}</button>}
          {thread.filter(m => m.kind === "memory_proposal").map(m => {
            const attachmentNotice = attachmentOmissionNotice(m.metadata);
            const candidates = (m.metadata?.proposals ?? []) as { kind: string; text: string }[];
            if (!candidates.length || !agent?.teamId) return null;
            return <div className="entry entry-assistant" style={hue} key={m.id}>
              <span className="entry-face"><Brain size={15} /></span>
              <div className="entry-main">
                <div className="entry-head"><strong>Memory proposals</strong><time>{stamp(m.createdAt)} · spec 48 · nothing saved yet</time></div>
                <div className="entry-text">{candidates.map((p, j) => <div className="row" key={j} style={{ marginBottom: 6 }}>
                  <span className="memory-kind" data-kind={p.kind}>{p.kind}</span>
                  <span className="row-main"><b>{p.text}</b></span>
                  <span className="row-actions">
                    <button className="ghost" type="button" disabled={writeBlocked || busy} onClick={() => saveProposal(m.id, agent.teamId!, p)}><Check size={13} />Save</button>
                    <button className="icon-btn" type="button" title="Dismiss this proposal" disabled={writeBlocked || busy} onClick={() => discardProposal(m.id)}><X size={14} /></button>
                  </span>
                </div>)}</div>
                {attachmentNotice && <p className="hint" role="note">{attachmentNotice}</p>}
              </div>
            </div>;
          })}
          {thread.filter(m => m.kind !== "memory_proposal").map((m, i) => {
            const attachmentNotice = attachmentOmissionNotice(m.metadata);
            const fault = m.kind === "provider_error";
            const mine = m.role === "user";
            const isLast = m.id === lastReply?.id;
            return <div key={m.id}>
              {(i === 0 || dayLabel(thread[i - 1].createdAt) !== dayLabel(m.createdAt)) && <div className="rule-day"><span>{dayLabel(m.createdAt)}</span><i /></div>}
              <div style={mine ? undefined : hue} className={`entry ${mine ? "entry-user" : "entry-assistant"} ${fault ? "entry-fault" : ""}`}>
                <span className="entry-face">{mine ? <User size={15} /> : <FaceIcon agent={agent} />}</span>{mine && (m.metadata?.branchFrom || m === thread.filter(x => x.role === "user" && !x.metadata?.branchFrom).at(-1)) ? null : null}
                <div className="entry-main">
                  <div className="entry-head"><strong>{mine ? "You" : String(m.metadata?.authoredByName ?? agent.name)}</strong>{m.metadata?.branchFrom ? <span className="who">branched re-ask · the original stays</span> : null}{m.metadata?.handoffFrom ? <span className="who">via {String(m.metadata.handoffFrom)}</span> : null}<time>{clock(m.createdAt)}</time>{mine && <span className="entry-tools"><button className="icon-btn" type="button" title="Edit and re-ask — opens a branch; the original is never rewritten" disabled={busy || !canCompose} onClick={() => { updateDraftAt(draftAddress, current => ({ ...current, branching: { id: m.id, content: m.content }, text: m.content })); document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(); }}><Pencil size={13} /></button></span>}{m.metadata?.scheduled ? <span className="tag" style={{ color: "var(--ink-2)" }}>scheduled</span> : null}{fault ? <span className="tag" style={{ color: "var(--fault)" }}>not answered</span> : m.metadata?.stepLimit ? <span className="tag" style={{ color: "var(--waiting)" }}>tool-step cap</span> : m.metadata?.truncated ? <span className="tag" style={{ color: "var(--waiting)" }}>budget reached</span> : m.metadata?.incomplete ? <span className="tag" style={{ color: m.metadata.stopped ? "var(--ink-2)" : "var(--waiting)" }}>{m.metadata.stopped ? "stopped" : "partial"}</span> : null}<span className="entry-tools">{!mine && !fault && <CopyBtn text={m.content} label="Copy" />}</span></div>
                  {(() => { const r = splitReasoning(m.content); return <> <ReasoningFold text={m.content} model={m.metadata?.model ? String(m.metadata.model) : undefined} truncated={Boolean(m.metadata?.truncated)} />{r.answer || fault ? <div className="entry-text">{fault ? r.answer : <RichText text={r.answer} />}</div> : <div className="entry-text muted">{m.metadata?.truncated ? "The output budget this server gives the agent ran out while it was still reasoning. Raise it in Agent › Capabilities (effort or max tokens), or ask something shorter." : "The model wrote reasoning and stopped before answering. Nothing was invented to fill the gap — the block above is all it produced."}</div>}</>; })()}
                  {attachmentNotice && <p className="hint" role="note">{attachmentNotice}</p>}
                  {fault && <div className="fault-detail mono">provider: {String(m.metadata.provider)}{m.metadata.detail ? ` · ${String(m.metadata.detail).slice(0, 110)}` : ""}{m.metadata.quota ? " · daily budget reached" : ""}</div>}
                  {Array.isArray(m.metadata?.consulted) && (m.metadata.consulted as { name: string; question: string }[]).map(c => {
                    const peer = data.agents.find(a => a.name === c.name);
                    const hop = data.delegations.find(d => d.messageId === m.id && d.toAgentId === peer?.id);
                    return <div className="consult" key={c.name + c.question}>
                      <div className="consult-head"><ArrowLeft size={13} /><span><b>{agent.name}</b> consulted <b>{c.name}</b></span><time className="mono">{clock(m.createdAt)}</time></div>
                      <p className="consult-q">{c.question}</p>
                      {hop ? <><ReasoningFold text={hop.answer} model={hop.model} /><div className="consult-a">{splitReasoning(hop.answer).answer || "Their answer was reasoning only — see the block above."}</div></> : <p className="consult-a muted">Their answer is recorded but was not kept for display.</p>}
                    </div>;
                  })}
                  <MessageProposalActions m={m} agent={agent} data={data} writeBlocked={writeBlocked} busy={busy} onAction={act} />
                  {(() => {
                    const sources = Array.isArray(m.metadata?.sources) ? m.metadata.sources as { title?: string; url?: string; index?: number }[] : [];
                    const report = (m.metadata?.citations ?? null) as { unresolved?: unknown } | null;
                    const unresolved = Array.isArray(report?.unresolved) ? report.unresolved.filter((n): n is number => typeof n === "number") : [];
                    if (!sources.length && !unresolved.length) return null;
                    return <>
                      {sources.length ? <p className="hint">Sources: {sources.map((s, i) => <span key={`${s.url}-${i}`}>{i ? " · " : ""}<a href={String(s.url)} target="_blank" rel="noreferrer noopener">[{s.index ?? i + 1}] {String(s.title || s.url)}</a></span>)}</p> : null}
                      {unresolved.length ? <p className="hint" style={{ color: "var(--waiting)" }}>Cited [{unresolved.join("], [")}] but no tool returned that number — those claims are not backed by anything this seat retrieved.</p> : null}
                    </>;
                  })()}
                  {isLast && provenance && <details className="prov">
                    <summary>
                      <span className="prov-state">{provenance.state}</span>
                      <span className="prov-provider">{provenance.provider}</span><span className="prov-model">{provenance.model ?? "no model"}</span>
                      <span className="push prov-mono">{provenance.r.answer.length} chars{provenance.r.reasoning ? ` · ${provenance.r.reasoning.length} reasoning` : ""}{provenance.model ? ` · ${est(provenance.r.answer)} tokens (est.)` : ""}{memoryNote(lastReply?.metadata)} · saved {provenance.saved}</span>
                    </summary>
                    <p className="prov-note">{provenance.fault ? "No model answer exists for this turn. Nothing was invented to fill it." : provenance.state === "stopped by you" ? "You stopped this one. What is here is everything that had arrived; it was not replayed." : provenance.state === "partial" ? "The connection died mid-reply. What is here is what arrived; it was not replayed, because replaying would duplicate text you already watched." : provenance.state === "tool-step cap" ? "The seat reached the tool-step cap for one turn. The answer above is what it had produced; nothing was invented to finish it. Ask again to continue, or raise the seat's turn ceiling." : provenance.state === "budget reached" ? "The provider stopped at the output budget, which this server sets per agent. The reasoning that filled it is kept verbatim; nothing was invented to close the sentence." : provenance.state === "reasoning only" ? "The model streamed reasoning and then stopped. The stored row is exactly that, and the thread says so rather than showing a blank bubble." : "Stored in PostgreSQL. Reloading shows the same text."}</p>
                    {memoriesUsed(lastReply?.metadata).length > 0 && <div className="mem-used">{memoriesUsed(lastReply?.metadata).map(n => <p key={n.id}><b>{n.kind}</b> · {n.text}</p>)}</div>}
                  </details>}
                </div>
              </div>
            </div>;
          })}

          {pending && !threadHasPending && <div className="entry entry-user"><span className="entry-face"><User size={15} /></span><div className="entry-main"><div className="entry-head"><strong>You</strong><time>sending</time></div><div className="entry-text">{pending}</div></div></div>}
          {activeTurn && (() => { const live = splitReasoning(stream); return <div className="entry entry-assistant entry-live" style={hue}>
            <span className="entry-face"><FaceIcon agent={agent} /></span>
            <div className="entry-main">
              <div className="entry-head"><strong>{agent.name}</strong><time>{toolState ? `using ${toolState.name}` : live.answer ? "answering" : live.reasoning ? "reasoning" : consulting ? "consulting" : "waiting"}</time>
                <span className="entry-tools"><button className="stop-btn" type="button" onClick={stopFromEntry} title="Stop this reply; what has already arrived is kept"><Square size={11} fill="currentColor" />Stop</button></span>
              </div>
              <ReasoningFold text={stream} model={answering?.model} streaming />
              {toolState && <div className="consult"><div className="consult-head"><WandSparkles size={13} /><span><b>{toolState.name}</b> · {toolState.status}</span></div>{toolState.detail && <p className="consult-q">{toolState.detail}</p>}</div>}
              <div className="entry-text">{consulting ? <span className="consulting">Consulting {consulting.to} — {consulting.question}</span> : null}{live.answer || (live.reasoning || consulting ? "" : toolState ? `Running ${toolState.name}…` : "Waiting for the model…")}{stream ? <span className="caret" /> : null}</div>
            </div>
          </div>; })()}
          <div ref={endRef} />
        </div>}

        {pane === "scheduler" && <div className="pane">
          <div className="pane-head"><div><p>{data.scheduler.headline === "always-on" ? "Your scheduler is live: due routines fire on time, even with nobody in the app." : "Routines fire only while something is watching the clock. Open the 24/7 tab to make it permanent."}</p></div><div className="push" /><button disabled={writeBlocked} className="primary" onClick={() => { setRoutineForm({ name: "", description: "", schedule: "Every day at 8:00 AM", agentId: agent?.id ?? "" }); setDialog("routine"); }}><Plus size={15} />New routine</button></div>
          {/* Spec 30 — the durable queue's public state: what a worker is holding, what is waiting, and the pause switch. */}
          <div className="block" style={{ marginBottom: 14 }}>
            <div className="kv"><span>Queue worker</span><span className="push"><span className={`chip ${data.queue.workerLive ? "ran" : data.queue.pending > 0 ? "waiting" : "idle"}`}><i />{data.queue.workerLive ? "live" : data.queue.lastSeenAt ? "stale — jobs wait" : "not running"}</span>{data.queue.lastSeenAt && <time className="mono" style={{ marginLeft: 8 }}>pid {data.queue.pid ?? "—"} · seen {ago(data.queue.lastSeenAt)} ago</time>}</span></div>
            <div className="kv"><span>Queued jobs waiting</span><span className="push mono">{data.queue.pending}</span></div>
            <div className="kv"><span>Running jobs with missing or expired lease</span><span className="push mono">{data.queue.stalled}</span></div>
            {data.queue.stalled > 0 && <p className="hint">These jobs need inspection, not automatic replay. An external action may already have occurred; review the recorded run and delivery history.</p>}
            {typeof data.queue.longRunningRuns === "number" && <div className="kv"><span>Runs still recorded as running after 15 minutes</span><span className="push mono">{data.queue.longRunningRuns}</span></div>}
            {(data.queue.longRunningRuns ?? 0) > 0 && <p className="hint">Age alone cannot tell whether these runs are active or interrupted. Review Runs, queue lease status and recorded effects before taking action. Do not assume failure or replay the work.</p>}
            <div className="kv"><span>Automatic work</span><span className="push">{data.queue.paused
              ? <button className="ghost" disabled={writeBlocked || busy} onClick={() => act("resumeWork", {}, "Work resumed — due schedules and queued jobs can continue")}><Play size={14} />Resume work</button>
              : <button className="ghost" disabled={writeBlocked || busy} onClick={() => act("pauseWork", {}, "Work paused — new scheduled and queue claims wait; already-claimed work may finish")}><Pause size={14} />Pause work</button>}</span></div>
            {data.jobs.length ? <details className="reasoning"><summary>recent queue activity · {data.jobs.length}</summary><div className="reasoning-body">{data.jobs.slice(0, 10).map(j => <p key={j.id} className="mono" style={{ margin: "0 0 4px" }}>{stamp(j.createdAt)} · {j.kind} · {j.stalled ? "running — lease needs inspection" : j.status === "RUNNING" ? "running — lease current at check" : j.status.toLowerCase()} · attempt {j.attempts}/{j.maxAttempts}{j.lastError ? ` · ${j.lastError.slice(0, 90)}` : ""}</p>)}</div></details> : null}
          </div>
          <div className="pane-tabs"><Tabs value={autoTab} onChange={setAutoTab} items={[{ id: "routines", label: "Routines", count: data.routines.length }, { id: "runs", label: "Runs", count: data.runs.length }, { id: "evals", label: "Evals", count: data.evals.tasks.length }, { id: "goals", label: "Goals", count: data.goals.length }, { id: "always-on", label: "24/7 control room" }]} /></div>
          {autoTab === "goals" && <div>
            <h2 className="pane-h2">Attention<span className="mono">{data.attention.filter(a => a.status === "open").length} open</span></h2>
            <p className="hint">One deduplicated item per observation, with the evidence it stood on — never notification spam. Dismissed things may return as genuinely new events; resolved ones stay resolved.</p>
            {data.attention.length ? <div className="rows">{data.attention.map(a => <div className="row" key={a.id}>
              <span className="row-face">{a.severity === "urgent" ? <Zap size={15} /> : <ListChecks size={15} />}</span>
              <span className="row-main"><strong>{a.title}</strong><span>{a.body}</span><span className="row-when">{a.kind} · seen {ago(a.lastSeenAt)} ago{a.resolvedAt ? ` · resolved ${ago(a.resolvedAt)} ago` : ""}</span></span>
              <span className="row-side"><span className={`chip ${a.status === "open" ? "waiting" : a.status === "resolved" ? "ran" : "idle"}`}><i />{a.status}</span></span>
              <span className="row-actions">{["open", "snoozed"].includes(a.status) && <>
                <button className="ghost" disabled={writeBlocked || busy} onClick={() => act("updateAttention", { attentionId: a.id, status: "seen" })}>Seen</button>
                <button className="ghost" disabled={writeBlocked || busy} onClick={() => act("updateAttention", { attentionId: a.id, status: "resolved" }, "Marked resolved")}>Resolve</button>
                <button className="icon-btn" title="Dismiss" disabled={writeBlocked || busy} onClick={() => act("updateAttention", { attentionId: a.id, status: "dismissed" })}><X size={15} /></button>
              </>}</span>
            </div>)}</div> : <div className="blank"><h3>Nothing needs you</h3><p>Watches that observe and goals that care will leave one item here each, with the evidence — never one per poll.</p></div>}

            <h2 className="pane-h2">Proactive digest<span className="mono">spec 44 · model-free</span></h2>
            <p className="hint">One message per cadence, delivered to a channel: what needs you now, what the failure ladder paused, what dead-lettered, and whether the queue is really moving. Built from stored rows — it ships even with no model key.</p>
            {data.digest.length ? data.digest.map(d => <div className="row" key={d.id}>
              <span className="row-face"><CalendarDays size={15} /></span>
              <span className="row-main"><strong>{d.cadence}</strong><span>{d.channelId ? `to ${data.channels.find(c => c.id === d.channelId)?.name ?? "removed channel"}` : "no channel chosen yet — it will skip and say so"}</span><span className="row-when">{d.enabled ? <>next {d.nextSendAt ? `${dayLabel(d.nextSendAt)} ${clock(d.nextSendAt)}` : "not scheduled"}</> : "paused"}{d.lastSentAt ? ` · last sent ${ago(d.lastSentAt)} ago` : " · never sent"}</span></span>
              <span className="row-side"><span className={`chip ${d.enabled ? "ran" : "idle"}`}><i />{d.enabled ? "on" : "off"}</span></span>
              <span className="row-actions">
                <button className="ghost" disabled={writeBlocked || busy} onClick={() => act("updateDigest", { digestId: d.id, enabled: !d.enabled }, d.enabled ? "Digest paused" : "Digest resumed")}>{d.enabled ? <><Pause size={14} />Pause</> : <><Play size={14} />Resume</>}</button>
                <button className="icon-btn" title="Delete digest" disabled={writeBlocked || busy} onClick={() => setAskDelete({ kind: "digest", id: d.id, name: `Digest ${d.cadence}` })}><Trash2 size={15} /></button>
              </span>
            </div>) : <div className="stack"><div className="block">
              <div className="field"><label htmlFor="dg-cad">Cadence</label><input disabled={writeBlocked} id="dg-cad" maxLength={120} value={digestForm.cadence} onChange={e => setDigestForm({ ...digestForm, cadence: e.target.value })} /><span className="hint">Same schedule vocabulary as routines — “Every weekday at 8:00 AM”.</span></div>
              <div className="field"><label htmlFor="dg-ch">Deliver to</label><select disabled={writeBlocked} id="dg-ch" value={digestForm.channelId} onChange={e => setDigestForm({ ...digestForm, channelId: e.target.value })}><option value="">Choose a channel…</option>{data.channels.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select><span className="hint">Create one in Integrations › Channels first — webhook and Slack both work.</span></div>
              <button className="primary" disabled={writeBlocked || (busy || !digestForm.cadence.trim() || !digestForm.channelId)} onClick={async () => { if (await act("createDigest", digestForm, "Digest scheduled")) setDigestForm({ cadence: "Every weekday at 8:00 AM", channelId: "" }); }}>Schedule digest</button>
            </div></div>}

            <h2 className="pane-h2">Goals<span className="mono">{data.goals.length}</span></h2>
            <div className="stack"><div className="block">
              <div className="field"><label htmlFor="goal-title">Goal</label><input disabled={writeBlocked} id="goal-title" maxLength={120} placeholder="Keep the release page accurate" value={goalForm.title} onChange={e => setGoalForm({ ...goalForm, title: e.target.value })} /></div>
              <div className="field"><label htmlFor="goal-desc">What it means</label><textarea disabled={writeBlocked} id="goal-desc" rows={2} maxLength={2000} value={goalForm.description} onChange={e => setGoalForm({ ...goalForm, description: e.target.value })} /></div>
              <div className="field"><label htmlFor="goal-crit">How you would know it is being met</label><input disabled={writeBlocked} id="goal-crit" maxLength={2000} placeholder="The changelog section matches the latest tag" value={goalForm.successCriteria} onChange={e => setGoalForm({ ...goalForm, successCriteria: e.target.value })} /></div>
              <div className="field"><label htmlFor="goal-cadence">Cadence</label><input disabled={writeBlocked} id="goal-cadence" maxLength={120} value={goalForm.cadence} onChange={e => setGoalForm({ ...goalForm, cadence: e.target.value })} /><span className="hint">Same schedule vocabulary as routines — “Every day at 8:00 AM”, “Every hour”, “Every week”.</span></div>
              <button className="primary" disabled={writeBlocked || (busy || !goalForm.title.trim())} onClick={async () => { if (await act("createGoal", goalForm, "Goal created")) setGoalForm({ title: "", description: "", successCriteria: "", cadence: "Every day at 8:00 AM" }); }}>Save goal</button>
            </div></div>
            {data.goals.length ? <div className="rows">{data.goals.map(g => <div className="row" key={g.id}>
              <span className="row-face"><Compass size={15} /></span>
              <span className="row-main"><strong>{g.title}</strong><span>{g.description}{g.successCriteria ? ` · knows: ${g.successCriteria}` : ""} · {g.cadence}</span><span className="row-when">{g.status === "active" ? <>next check {g.nextCheckAt ? `${dayLabel(g.nextCheckAt)} ${clock(g.nextCheckAt)}` : "not scheduled"}</> : "paused"}{g.lastCheckedAt ? ` · checked ${ago(g.lastCheckedAt)} ago` : ""} · {data.watches.filter(w => w.goalId === g.id).length} watch(es)</span></span>
              <span className="row-side"><span className={`chip ${g.status === "active" ? "ran" : "idle"}`}><i />{g.status}</span></span>
              <span className="row-actions">
                <button className="ghost" disabled={writeBlocked || busy} onClick={() => { setWatchForGoal(g.id); setWatchForm(f => ({ ...f, goalId: g.id })); }}><Plus size={14} />Watch</button>
                <button className="ghost" disabled={writeBlocked || busy} onClick={() => act("toggleGoal", { goalId: g.id }, g.status === "active" ? "Goal paused" : "Goal resumed")}>{g.status === "active" ? <><Pause size={14} />Pause</> : <><Play size={14} />Resume</>}</button>
                <button className="icon-btn" title="Delete goal" disabled={writeBlocked || busy} onClick={() => setAskDelete({ kind: "goal", id: g.id, name: g.title })}><Trash2 size={15} /></button>
              </span>
            </div>)}</div> : <div className="blank"><h3>No goals</h3><p>A goal is a responsibility an agent checks on a cadence until you say otherwise. Attach watches to it and the observations land in Attention.</p></div>}

            {(watchForGoal || data.watches.some(w => !w.goalId)) && <h2 className="pane-h2">Watches<span className="mono">{data.watches.length}</span></h2>}
            {watchForGoal && <div className="stack"><div className="block">
              <div className="field"><label htmlFor="watch-title">What it watches</label><input disabled={writeBlocked} id="watch-title" maxLength={120} placeholder="Release page" value={watchForm.title} onChange={e => setWatchForm({ ...watchForm, title: e.target.value })} /></div>
              <div className="field"><label htmlFor="watch-url">URL</label><input disabled={writeBlocked} id="watch-url" maxLength={2000} placeholder="https://example.com/releases" value={watchForm.url} onChange={e => setWatchForm({ ...watchForm, url: e.target.value })} /><span className="hint">The fetch policy refuses private and metadata addresses at creation — a watch that could never check is refused once, here.</span></div>
              <div className="field"><label htmlFor="watch-cond">Condition</label><select disabled={writeBlocked} id="watch-cond" value={watchForm.condition} onChange={e => setWatchForm({ ...watchForm, condition: e.target.value })}><option value="changed">the page changed</option><option value="contains">page contains…</option><option value="not_contains">page stops containing…</option></select></div>
              {watchForm.condition !== "changed" && <div className="field"><label htmlFor="watch-comp">Comparator</label><input disabled={writeBlocked} id="watch-comp" maxLength={400} value={watchForm.comparator} onChange={e => setWatchForm({ ...watchForm, comparator: e.target.value })} /></div>}
              <div className="field"><label htmlFor="watch-cad">Cadence</label><input disabled={writeBlocked} id="watch-cad" maxLength={120} value={watchForm.cadence} onChange={e => setWatchForm({ ...watchForm, cadence: e.target.value })} /></div>
              <button className="primary" disabled={writeBlocked || (busy || !watchForm.title.trim() || !watchForm.url.trim())} onClick={async () => { if (await act("createWatch", watchForm, "Watch created — first check queued")) { setWatchForm({ title: "", url: "", condition: "changed", comparator: "", cadence: "Every hour", goalId: watchForGoal }); setWatchForGoal(null); } }}>Save watch</button>
            </div></div>}
            {data.watches.length ? <div className="rows">{data.watches.map(w => <div className="row" key={w.id}>
              <span className="row-face"><Globe2 size={15} /></span>
              <span className="row-main"><strong>{w.title}</strong><span>{w.url.slice(0, 80)} · {w.condition}{w.comparator ? ` “${w.comparator}”` : ""} · {w.cadence} · {data.goals.find(g => g.id === w.goalId)?.title ?? "no goal"}</span><span className="row-when">{w.enabled ? <>next {w.nextCheckAt ? `${dayLabel(w.nextCheckAt)} ${clock(w.nextCheckAt)}` : "not scheduled"}</> : w.failStreak >= 3 ? `paused after ${w.failStreak} failures` : "paused"}{w.lastCheckedAt ? ` · checked ${ago(w.lastCheckedAt)} ago` : ""}{w.lastError ? ` · last error: ${w.lastError.slice(0, 80)}` : ""}</span></span>
              <span className="row-side"><span className={`chip ${!w.enabled ? "idle" : w.failStreak > 0 ? "fault" : "ran"}`}><i />{!w.enabled ? "paused" : w.failStreak > 0 ? `${w.failStreak} failing` : "watching"}</span></span>
              <span className="row-actions">
                <button className="ghost" disabled={writeBlocked || busy} onClick={() => act("toggleWatch", { watchId: w.id }, w.enabled ? "Watch paused" : "Watch resumed — failure ladder reset")}>{w.enabled ? <><Pause size={14} />Pause</> : <><Play size={14} />Resume</>}</button>
                <button className="icon-btn" title="Delete watch" disabled={writeBlocked || busy} onClick={() => setAskDelete({ kind: "watch", id: w.id, name: w.title })}><Trash2 size={15} /></button>
              </span>
            </div>)}</div> : null}
          </div>}
          {autoTab === "always-on" && <AlwaysOn info={data.scheduler} origin={origin} routineCount={data.routines.length} enabledCount={data.routines.filter(r => r.enabled).length} onRefresh={() => { void load(); }}
            canCreateRoutine={!writeBlocked} onPreset={schedule => { setRoutineForm({ name: "", description: "", schedule, agentId: agent?.id ?? data.agents[0]?.id ?? "" }); setDialog("routine"); }} />}
          {autoTab === "evals" && <div>
            <div className="kv"><span>Pass rate (scored)</span><span className="push mono">{data.evals.summary.passRate === null ? "no scored attempts" : `${Math.round(data.evals.summary.passRate * 100)}% of ${data.evals.summary.scored} scored`}</span></div>
            <div className="kv"><span>Attempts</span><span className="push mono">{data.evals.summary.attempts} total · {data.evals.summary.passed} passed · {data.evals.summary.failed} failed · {data.evals.summary.skipped} skipped · {data.evals.summary.errored} errored{data.evals.summary.unclassified > 0 ? ` · ${data.evals.summary.unclassified} unclassified` : ""}</span></div>
            <div className="kv"><span>Median duration</span><span className="push mono">{data.evals.summary.medianMs === null ? "no measurement" : `${data.evals.summary.medianMs} ms`}</span></div>
            <p className="hint">These totals cover every recorded attempt in this workspace, not the newest page below. Pass rate and median duration use scored attempts only; skips and errors remain visible in the breakdown.</p>
            <p className="hint">One prompt, one answer, one expected fragment. The score is a case-insensitive substring check, not a model judge — cheap, replayable, and exactly as narrow as it looks.</p>
            <h2 className="pane-h2">Suites<span className="mono">tasks + a call ceiling</span></h2>
            <div className="stack"><div className="block">
              <div className="field"><label htmlFor="su-name">Suite name</label><input disabled={writeBlocked} id="su-name" maxLength={80} placeholder="Weekly baseline" value={suiteForm.name} onChange={e => setSuiteForm({ ...suiteForm, name: e.target.value })} /></div>
              <div className="field"><label htmlFor="su-agent">Seat</label><select disabled={writeBlocked} id="su-agent" value={suiteForm.agentId} onChange={e => setSuiteForm({ ...suiteForm, agentId: e.target.value, taskIds: [] })}>{data.agents.map(a => <option key={a.id} value={a.id}>{a.name} — {a.role}</option>)}</select></div>
              <div className="field"><label htmlFor="su-ceiling">Call ceiling</label><input disabled={writeBlocked} id="su-ceiling" type="number" min={1} max={50} step={1} aria-describedby={suiteSetupWarning ? "suite-ceiling-hint suite-ceiling-warning" : "suite-ceiling-hint"} value={suiteForm.callCeiling} onChange={e => setSuiteForm({ ...suiteForm, callCeiling: Math.max(1, Math.min(50, Math.floor(Number(e.target.value) || 1))) })} /><span className="hint" id="suite-ceiling-hint">The run stops before the next task once this many model calls are spent.</span>{suiteSetupWarning && <span className="hint" id="suite-ceiling-warning" role="status">{suiteSetupWarning}</span>}</div>
              <div className="field"><label htmlFor="su-cad">Cadence (spec 54)<span className="mono">continuous evals</span></label><input disabled={writeBlocked} id="su-cad" maxLength={120} placeholder="Every Monday at 9:00 AM — empty = on demand" value={suiteForm.cadence} onChange={e => setSuiteForm({ ...suiteForm, cadence: e.target.value })} /><span className="hint">With a cadence the tick enqueues the suite as a durable job; without one it runs when you or CI says so.</span></div>
              <div className="field"><label>Tasks</label>{data.evals.tasks.filter(t => t.agentId === suiteForm.agentId).map(t => <label key={t.id} className="check-row"><input disabled={writeBlocked} type="checkbox" checked={suiteForm.taskIds.includes(t.id)} onChange={e => setSuiteForm({ ...suiteForm, taskIds: e.target.checked ? [...suiteForm.taskIds, t.id] : suiteForm.taskIds.filter(id => id !== t.id) })} /><span>{t.name}</span></label>)}{!data.evals.tasks.some(t => t.agentId === suiteForm.agentId) && <span className="hint">This seat has no eval tasks yet.</span>}</div>
              <button className="primary" disabled={writeBlocked || (busy || !suiteForm.name.trim() || !suiteForm.taskIds.length || suiteForm.taskIds.length > 50)} onClick={async () => { const r = await act("createSuite", { ...suiteForm, cadence: suiteForm.cadence || undefined }, "Suite saved"); if (r) setSuiteForm(f => ({ ...f, name: "", taskIds: [], cadence: "" })); }}>Save suite</button>
            </div></div>
            {data.evals.suites.length ? <div className="rows">{data.evals.suites.map(s => <div className="row" key={s.id}>
              <span className="row-face"><ListChecks size={15} /></span>
              <span className="row-main"><strong>{s.name}</strong><span>{byId(s.agentId)?.name ?? "removed agent"} · {s.taskIds.length} task(s) · ceiling {s.callCeiling} · {s.modelCalls} call(s) spent{s.cadence ? ` · ${s.cadence}` : " · on demand"}</span><span className="row-when">{s.startedAt ? `${s.passed} passed · ${s.failed} failed · ${s.skipped} skipped · ${s.errored} error · ${s.passRate === null ? "no scored attempts" : `${Math.round(s.passRate * 100)}% of scored`}` : "not run yet"}</span>{suiteCallCeilingWarning(s.taskIds.length, s.callCeiling) && <span className="row-when">{suiteCallCeilingWarning(s.taskIds.length, s.callCeiling)}</span>}</span>
              <span className="row-side"><span className={`chip ${s.status === "COMPLETE" ? "ran" : suiteStopEvidence(s.status) ? "waiting" : "idle"}`} title={suiteStopEvidence(s.status)?.detail}><i />{suiteStopEvidence(s.status)?.label ?? s.status.toLowerCase()}</span></span>
              <span className="row-actions">
                <button className="ghost" disabled={writeBlocked || busy} onClick={async () => { const r = await act("runSuite", { suiteId: s.id }); const res = r?.suite as { status?: string; modelCalls?: number } | undefined; if (res?.status) setToast(`Suite ${suiteStopEvidence(res.status, "current")?.label ?? res.status.toLowerCase()} · ${res.modelCalls ?? 0} call(s)`); }}><Play size={14} />Run</button>
                <button className="icon-btn" title="Delete suite" disabled={writeBlocked || busy} onClick={() => setAskDelete({ kind: "suite", id: s.id, name: s.name })}><Trash2 size={15} /></button>
              </span>
            </div>)}</div> : <div className="blank"><h3>No suites yet</h3><p>Name a set of tasks and a call ceiling. Running it stores its own counts; no percentage appears until a task is scored.</p></div>}
            <h2 className="pane-h2">History &amp; trend<span className="mono">spec 45 · {data.suiteRuns.length} run(s)</span></h2>
            {data.suiteRuns.length ? <div className="rows">{data.evals.suites.map(s => {
              const runs = data.suiteRuns.filter(h => h.suiteId === s.id).slice(0, 8);
              const revisions = runs.slice(0, -1).filter(h => (h.passed + h.failed) && h.passed / (h.passed + h.failed) < 1).length;
              if (!runs.length) return null;
              const history = runs.map(run => ({ run, evidence: describeHistoricalEvalRun(run) }));
              const latest = history[0].evidence;
              const comparison = runs[1] ? compareSuiteBenchmarks(runs[0], runs[1]) : null;
              return <div className="row" key={s.id}>
                <span className="row-face"><Gauge size={15} /></span>
                <span className="row-main"><strong>{s.name}</strong><span>{history.map(({ run, evidence }) => <span key={run.id} className={`chip ${evidence.tone}`} title={evidence.detail} aria-label={`${evidence.label}; ${evidence.detail}`} style={{ marginRight: 4 }}><i />{evidence.label}</span>)}<span className="mono">{runs[0].trigger}</span></span><span className="row-when">{latest.passRate === null ? "latest run: no scored attempts" : `latest run: ${Math.round(latest.passRate * 100)}% of scored${latest.evidence === "incomplete" ? " · incomplete" : ""}`}{latest.coverage ? ` · ${latest.coverage.scored}/${latest.coverage.expected} intended scored · ${latest.coverage.missing} missing · ${latest.coverage.unstarted} unstarted` : " · original task total unknown"} · {runs[0].skipped} skipped · {runs[0].errored} errored{latest.gate ? ` · ${latest.gate.requireComplete ? "strict" : "default"} CI gate ≥ ${Math.round(latest.gate.threshold * 100)}%: ${latest.gate.verdict}` : ""}{comparison ? ({ comparable:" · same fully scored benchmark as previous run", different:" · benchmark inputs changed", unknown:" · benchmark comparability unknown", incomplete:" · matching inputs, incomplete scored coverage" })[comparison] : ""} · {revisions} historical re-run(s) after a failure</span></span>
                <span className="row-side"><span className="mono">{stamp(runs[0].startedAt)}</span></span>
              </div>;
            })}</div> : <div className="blank"><h3>No suite history yet</h3><p>Run a suite; every run is a stored point, and `npm run evals` gates CI on the same sequence.</p></div>}
            <p className="hint">New history records original task counts and actual CI gate policy/verdict where applicable. Older rows without those fields show only the scored subset; a 1/1 result alone does not prove all intended tasks ran. Manual and queued runs do not record a gate verdict. Older recorded ceiling stops could also mean other halts; new explicit task halts are marked stopped early.</p>
            <p className="hint">For CI that requires full coverage, use <span className="mono">npm run evals -- --require-complete</span> (optionally <span className="mono">--suite &quot;Name&quot;</span>). The default gate checks scored pass rate against EVAL_GATE_MIN_PASS (default 90%); incomplete execution is not a full pass.</p>
            <h2 className="pane-h2">New task<span className="mono">agent + prompt + expected fragment</span></h2>
            <div className="stack"><div className="block">
              <div className="field"><label htmlFor="ev-name">Task name</label><input disabled={writeBlocked} id="ev-name" maxLength={80} placeholder="Reports the current time for Berlin" value={evalForm.name} onChange={e => setEvalForm({ ...evalForm, name: e.target.value })} /></div>
              <div className="field"><label htmlFor="ev-agent">Seat</label><select disabled={writeBlocked} id="ev-agent" value={evalForm.agentId} onChange={e => setEvalForm({ ...evalForm, agentId: e.target.value })}>{data.agents.map(a => <option key={a.id} value={a.id}>{a.name} — {a.role}</option>)}</select></div>
              <div className="field"><label htmlFor="ev-prompt">Prompt</label><textarea disabled={writeBlocked} id="ev-prompt" rows={3} maxLength={4000} placeholder="State the current time in Europe/Berlin, and say which tool or fact you used." value={evalForm.prompt} onChange={e => setEvalForm({ ...evalForm, prompt: e.target.value })} /></div>
              <div className="field"><label htmlFor="ev-expected">Expected fragment</label><input disabled={writeBlocked} id="ev-expected" maxLength={500} placeholder="Europe/Berlin" value={evalForm.expected} onChange={e => setEvalForm({ ...evalForm, expected: e.target.value })} /><span className="hint">The answer passes when it contains this text, case-insensitive. Keep it a fact, not a phrasing.</span></div>
              <button className="primary" disabled={writeBlocked || (busy || !evalForm.name.trim() || !evalForm.agentId || !evalForm.prompt.trim() || !evalForm.expected.trim())} onClick={async () => { const r = await act("createEvalTask", evalForm, "Eval task saved"); if (r) setEvalForm(f => ({ ...f, name: "", prompt: "", expected: "" })); }}>Save task</button>
            </div></div>
            <h2 className="pane-h2">Tasks<span className="mono">{data.evals.tasks.length}</span></h2>
            {data.evals.tasks.length ? <div className="rows">{data.evals.tasks.map(t => {
              const results = data.evals.results.filter(r => r.taskId === t.id);
              const last = results[0];
              return <div className="row" key={t.id}>
                <span className="row-face"><Gauge size={15} /></span>
                <span className="row-main"><strong>{t.name}</strong><span>{byId(t.agentId)?.name ?? "removed agent"} · expects “{t.expected}” · {results.length} attempt(s)</span><span className="row-when">{last ? `${last.status.toLowerCase()} · ${last.durationMs} ms · ${last.detail.slice(0, 160)}` : "not run yet"}</span></span>
                <span className="row-side">{last ? <span className={`chip ${last.status === "PASS" ? "ran" : last.status === "FAIL" ? "fault" : last.status === "SKIPPED" ? "waiting" : "idle"}`}><i />{last.status.toLowerCase()}</span> : <span className="chip idle"><i />not run</span>}</span>
                <span className="row-actions">
                  <button className="ghost" disabled={writeBlocked || busy} onClick={async () => { const r = await act("runEvalTask", { taskId: t.id }); const res = r?.result as { status?: string; detail?: string } | undefined; if (res?.status) setToast(`Eval ${res.status.toLowerCase()}${res.detail ? `: ${res.detail.slice(0, 120)}` : ""}`); }}><Play size={14} />Run</button>
                  <button className="icon-btn" title="Delete" disabled={writeBlocked || busy} onClick={() => setAskDelete({ kind: "eval", id: t.id, name: t.name })}><Trash2 size={15} /></button>
                </span>
              </div>;
            })}</div> : <div className="blank"><h3>No eval tasks</h3><p>Add one above. It runs the configured model and records what it measured.</p></div>}
            <h2 className="pane-h2">Recent results<span className="mono">{data.evals.results.length}</span></h2>
            {data.evals.results.length ? <div className="rows">{data.evals.results.slice(0, 12).map(r => <div className="row" key={r.id}>
              <span className="row-face"><Check size={14} /></span>
              <span className="row-main"><strong>{data.evals.tasks.find(t => t.id === r.taskId)?.name ?? "deleted task"}</strong><span>{byId(r.agentId)?.name ?? "removed agent"} · {r.durationMs} ms · {r.detail.slice(0, 220)}</span></span>
              <span className="row-side"><span className={`chip ${r.status === "PASS" ? "ran" : r.status === "FAIL" ? "fault" : r.status === "SKIPPED" ? "waiting" : "idle"}`}><i />{r.status.toLowerCase()}</span><time className="mono">{stamp(r.createdAt)}</time></span>
            </div>)}</div> : <div className="blank"><h3>No measurements yet</h3><p>Run a task and the result appears here with its duration and the scorer’s sentence.</p></div>}
          </div>}
          {autoTab === "routines" && <><h2 className="pane-h2">Routines<span className="mono">{data.routines.length}</span></h2>
          {data.routines.length ? <div className="rows">{data.routines.map(r => <div className="row" key={r.id}>
            <span className="row-face"><CalendarDays size={15} /></span>
            <span className="row-main"><strong>{r.name}</strong><span>{r.description} · {byId(r.agentId)?.name}</span><span className="row-when">{r.enabled ? <>next {r.nextRunAt ? `${dayLabel(r.nextRunAt)} ${clock(r.nextRunAt)}` : "not scheduled"} · {describeSchedule(r.schedule, r.timezone)}{r.failStreak > 0 ? ` · ${r.failStreak} failed in a row` : ""}</> : <>{r.failStreak >= 10 ? `switched off after ${r.failStreak} failures` : "paused"} · {r.schedule}</>}</span></span>
            <span className="row-actions">
              <span className="row-side">{r.lastStatus ? <State status={r.lastStatus} /> : null}</span>
              <button className="ghost" disabled={writeBlocked || busy} onClick={async () => { const res = await act("runRoutine", { routineId: r.id }, "Run finished — see Runs for the result"); if (res?.queued) setToast(`Queued as job ${(res.jobId as string).slice(0, 8)} — the worker claims it next; see the queue strip.`); }}><Play size={14} />Run now</button>
              <button className="icon-btn" title={r.enabled ? "Pause" : "Resume"} disabled={writeBlocked || busy} onClick={() => act("toggleRoutine", { routineId: r.id })}>{r.enabled ? <Pause size={15} /> : <Play size={15} />}</button>
              <button className="icon-btn" title="Delete" disabled={writeBlocked || busy} onClick={() => setAskDelete({ kind: "routine", id: r.id, name: r.name })}><Trash2 size={15} /></button>
            </span>
          </div>)}</div> : <div className="blank"><h3>No routines</h3><p>Ask an agent for something on a schedule and it will propose one.</p></div>}
          </>}{autoTab === "runs" && <><h2 className="pane-h2">Runs<span className="mono">{data.runs.length}</span></h2>
          {data.runs.length ? <div className="rows">{data.runs.map(r => <button className="row" key={r.id} onClick={() => setDialog(r)}>
            <span className="row-face"><Activity size={15} /></span>
            <span className="row-main"><strong>{r.title}</strong><span>{byId(r.agentId)?.name ?? "removed agent"} · {r.initiator === "person" ? "" : r.initiator === "routine" ? "started by its schedule · " : "started by an inbound trigger · "}{r.summary}</span></span>
            <span className="row-side"><State status={r.status} sample={isSample(r)} />{r.longRunning && <span className="hint">Long-running · inspect</span>}<time>{dayLabel(r.startedAt)} {clock(r.startedAt)}</time></span>
          </button>)}</div> : <div className="blank"><h3>No runs yet</h3><p>Run a routine and the request is recorded here.</p></div>}</>}
        </div>}

        {pane === "org" && <OrgManager tab={orgTab} team={activeTeam} sel={orgSel} agents={data.agents} teams={data.teams} busy={busy} act={act}
          onOpen={openSeat} onNewTeam={() => setDialog("team")} onAskDelete={(id, name) => setAskDelete({ kind: "team", id, name })}
          onChannel={openChannel} posts={channelCountOf}
          onDraft={() => { const lead = agent ?? data.agents[0]; if (!lead) return; openSeat(lead.id); updateDraftAt(addressFor("agent", lead.id), current => ({ ...current, text: "Build me an organisation for ", branching: null })); setTimeout(() => document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(), 80); }} />}

        {pane === "tools" && <div className="pane">
          <div className="pane-head"><div>
            <h1>{toolsTab === "connectors" ? "Connectors" : toolsTab === "local" ? "Local tools" : toolsTab === "channels" ? "Channels" : toolsTab === "sandbox" ? (data.sandbox.provider === "wsl" ? "WSL sandbox" : "Local OS sandbox") : toolsTab === "vault" ? "Credential vault" : toolsTab === "skills" ? "Skills" : "MCP servers"}</h1>
            <p>{toolsTab === "connectors" ? "Every integration this workspace really has: MCP bindings, delivery channels, Slack apps and inbound triggers. OAuth apps stay out until a real client exists." : toolsTab === "local" ? "Tools that run in this process right now — no credential and no sandbox." : toolsTab === "channels" ? "Where a finished run or a pending approval is posted, and how outside work comes in." : toolsTab === "sandbox" ? "An opt-in shell with a filesystem allowlist and no network by default." : toolsTab === "vault" ? "Secrets sealed with AES-256-GCM before they touch PostgreSQL. A row is a label; the value inside never comes back out." : toolsTab === "skills" ? "Saved, versioned workflows. A skill's tool grants are intersected with the seat's own at use — a skill can never widen access." : "MCP servers are configured per seat. Discovery classifies every tool the server exposes; an unannotated tool counts as a write."}</p>
          </div></div>
          {toolsTab === "connectors" && <p className="pane-note">Spec 43 — every card here is a live row: an MCP binding on a seat, a delivery channel, a Slack app, or an inbound trigger. OAuth apps stay out until a real client exists; when it does, this line is the only thing that changes.</p>}
          <div className={`connector-grid ${toolsTab !== "connectors" ? "is-hidden" : ""}`}>
            {data.agents.flatMap(a => (a.capabilities.mcpServers ?? []).map((srv, i) => <article className="connector-card" key={`mcp-${a.id}-${i}`}>
              <header><span className="row-face"><Link2 size={15} /></span><div><h3>{srv.name || "unnamed MCP server"}</h3><em>MCP · {a.name}</em></div><span className={`chip ${srv.transport === "http" ? "ran" : "idle"}`}><i />{srv.transport === "http" ? "http · callable" : "no transport"}</span></header>
              <p>{srv.url ?? "no endpoint configured"}</p>
            </article>))}
            {data.channels.map(c => <article className="connector-card" key={c.id}>
              <header><span className="row-face"><Webhook size={15} /></span><div><h3>{c.name}</h3><em>Channel · {c.kind}</em></div><span className={`chip ${c.enabled ? "ran" : "idle"}`}><i />{c.enabled ? `delivered ${c.delivered}` : "off"}</span></header>
              <p>to {c.targetHost || "unconfigured target"} · last {c.lastDeliveryAt ? ago(c.lastDeliveryAt) + " ago" : "never"}{c.failed > 0 ? ` · ${c.failed} failed` : ""}</p>
            </article>)}
            {data.slackConnections.map(c => <article className="connector-card" key={c.id}>
              <header><span className="row-face"><MessageSquare size={15} /></span><div><h3>{c.name}</h3><em>Slack app · {c.externalId || "unmapped"}</em></div><span className={`chip ${c.enabled ? "ran" : "idle"}`}><i />{c.enabled ? "listening" : "off"}</span></header>
              <p>@-mentions brief {data.teams.find(t => t.id === c.teamId)?.name ?? "no organisation"} · last event {c.lastEventAt ? ago(c.lastEventAt) + " ago" : "never"}</p>
            </article>)}
            {data.triggers.map(t => <article className="connector-card" key={t.id}>
              <header><span className="row-face"><Zap size={15} /></span><div><h3>{t.label}</h3><em>Trigger · {data.teams.find(x => x.id === t.teamId)?.name ?? "org"}</em></div><span className={`chip ${t.enabled ? "ran" : "idle"}`}><i />{t.enabled ? `fired ${t.hits}` : "revoked"}</span></header>
              <p>POST /api/trigger with its bearer token · token {t.tokenPreview ?? "sealed"} · last {t.lastFiredAt ? ago(t.lastFiredAt) + " ago" : "never"}</p>
            </article>)}
            {!mcpCount && !data.channels.length && !data.slackConnections.length && !data.triggers.length && <div className="blank"><h3>No connectors yet</h3><p>Real integrations live here once created: an MCP server on a seat (Capabilities), a delivery channel, a Slack app, or an inbound trigger. Nothing decorative is shown.</p></div>}
          </div>
          {toolsTab === "local" && <div className="local-console">
            <p className="pane-lede">Four run inside the server process and one fetches a public page through a policy that refuses private addresses. Each run is stored as a real run with a step — nothing here is a mock.</p>
            <div className="lc-runner">
              <label className="lc-seat" htmlFor="lc-agent">Run as</label>
              <select id="lc-agent" value={consoleAgent || agent?.id || ""} onChange={e => setConsoleAgent(e.target.value)} disabled={writeBlocked || (!data.agents.length)}>
                {data.agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <input value={consoleInput} onChange={e => setConsoleInput(e.target.value)} placeholder={consoleSpec.id === "calc" ? "2 * (3 + 4) - 1" : consoleSpec.id === "now_in_timezone" ? "Europe/Berlin or UTC @ 2026-10-06T12:00:00Z" : consoleSpec.id === "json_transform" ? "name.first::{\"name\":{\"first\":\"Ada\"}}" : consoleSpec.id === "web_fetch" ? "https://example.com/article" : "sha256::hello world or plain text"} aria-label="Tool input" disabled={writeBlocked || (!data.agents.length)} />
              <button className="primary" type="button" disabled={writeBlocked || (busy || !data.agents.length || !consoleInput.trim())} onClick={async () => {
                const r = await act("runTool", { agentId: consoleAgent || agent?.id, toolId: consoleSpec.id, toolInput: consoleInput });
                if (r?.tool) setToolRuns(prev => ({ ...prev, [consoleSpec.id]: r.tool }));
              }}>{busy ? "Running" : "Run"}</button>
            </div>
            {!data.agents.length && <p className="hint">No seat exists yet, so there is nothing to run these as. Create an agent first.</p>}
            <div className="rows">{localToolSpecs.map(t => <div className={`row ${consoleTool === t.id ? "on" : ""}`} key={t.id}>
              <span className="row-face"><WandSparkles size={15} /></span>
              <span className="row-main"><strong>{t.label}<span className="mono">{t.id}</span></strong><span>{t.description}</span></span>
              <span className="row-side"><span className="chip ran"><i />{t.id === "web_fetch" ? "policy-guarded" : "runs here"}</span></span>
              {toolRuns[t.id] && <span className="row-actions"><span className={`lc-out ${toolRuns[t.id].ok ? "ok" : "bad"}`} title={toolRuns[t.id].ok ? toolRuns[t.id].output : toolRuns[t.id].error}>{(toolRuns[t.id].ok ? toolRuns[t.id].output : toolRuns[t.id].error)?.slice(0, 120) ?? ""}</span></span>}
              <span className="row-actions"><button className="ghost" type="button" onClick={() => setConsoleTool(t.id)}>{consoleTool === t.id ? "in the runner" : "use"}</button></span>
            </div>)}</div>
          </div>}
          <div className={toolsTab === "sandbox" ? "tool-surface" : "is-hidden"}>
            <p className="pane-lede">Provider <span className="mono">{data.sandbox.provider}</span> · every command is a stored run with its step and audit event.</p>
            <p className="hint">An opt-in shell on this host: a filesystem allowlist and no network by default, no Docker and no VM. It has no desktop, browser stream, snapshot or takeover.{data.sandbox.provider === "local-os" ? <> On Windows, after reviewing the separate native-host dependency risk, install the pinned runtime with <span className="mono">npm ci --prefix sandbox-host</span>. If not already provisioned, run <span className="mono">node sandbox-host/node_modules/@anthropic-ai/sandbox-runtime/dist/cli.js windows-install --skip-profile-grant</span> once from an elevated native console (UAC).</> : data.sandbox.provider === "wsl" ? <> Commands run in bubblewrap inside WSL with all networking off.</> : null}</p>
            <div className="facts">
              <span className={`fact ${data.sandbox.capabilities.pty ? "live" : ""}`}><i className="fact-dot" />pty {data.sandbox.capabilities.pty ? "yes" : "no"}</span>
              <span className="fact">graphical {data.sandbox.capabilities.graphical ? "yes" : "no"}</span>
              <span className="fact">snapshots {data.sandbox.capabilities.snapshots ? "yes" : "no"}</span>
              <span className="fact">takeover {data.sandbox.capabilities.takeover ? "yes" : "no"}</span>
              <span className="fact">persistent home {data.sandbox.capabilities.persistentHome ? "yes" : "no"}</span>
            </div>
            {data.sandbox.provider === "unconfigured" && <div className="blank"><h3>Not configured</h3><p>Set <span className="mono">AROVA_SANDBOX_PROVIDER=wsl</span> (bubblewrap in WSL2) or <span className="mono">=local-os</span> (host runtime) on the server, restart, then run a command below. Until then it refuses without pretending.</p></div>}
            <div className="local-console">
              <div className="lc-runner">
                <label className="lc-seat" htmlFor="sb-agent">Run as</label>
                <select id="sb-agent" value={sandboxAgent || agent?.id || ""} onChange={e => setSandboxAgent(e.target.value)} disabled={writeBlocked || (!data.agents.length)}>{data.agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
                <input value={sandboxCommand} onChange={e => setSandboxCommand(e.target.value)} placeholder="echo arova-sandbox-ok" aria-label="Sandbox command" disabled={writeBlocked || (!data.agents.length)} />
                <button className="primary" type="button" disabled={writeBlocked || (busy || !data.agents.length || !sandboxCommand.trim())} onClick={async () => { const r = await act("runSandboxCommand", { agentId: sandboxAgent || agent?.id, command: sandboxCommand }); const s = r?.sandbox as { ok: boolean; output?: string; error?: string; provider?: string; runId?: string } | undefined; if (s) setSandboxResult(s); }}>{busy ? "Running" : "Run"}</button>
                <button className="ghost" type="button" disabled={writeBlocked || (busy || !data.agents.length)} onClick={async () => { const command = "echo arova-sandbox-ok"; setSandboxCommand(command); const r = await act("runSandboxCommand", { agentId: sandboxAgent || agent?.id, command }); const s = r?.sandbox as { ok: boolean; output?: string; error?: string; provider?: string; runId?: string } | undefined; if (s) setSandboxResult(s); }}>Check</button>
              </div>
              {data.sandbox.provider === "local-os" && <p className="hint">On Windows, after reviewing the separate native-host dependency risk, install the pinned runtime with <span className="mono">npm ci --prefix sandbox-host</span>. If not already provisioned, run <span className="mono">node sandbox-host/node_modules/@anthropic-ai/sandbox-runtime/dist/cli.js windows-install --skip-profile-grant</span> once from an elevated native console (UAC) with the Secondary Logon service running; workspaces live under <span className="mono">C:\Users\Public\arova\sandboxes</span>, outside your profile, because the sandbox account cannot read it. The runtime also denies the sandbox account remote logon, so it cannot start inside a Remote Desktop session. Skipping the profile grant is deliberate: the sandbox does not need your home directory, and granting it rewrites the profile&apos;s ACLs.</p>}
              {data.sandbox.provider === "wsl" && <p className="hint">WSL + bubblewrap: every command runs in new user, pid and network namespaces with a read-only root, a writable workspace under <span className="mono">/var/tmp/arova-sandboxes</span>, and a private <span className="mono">/tmp</span>. Your Linux home and your Windows profile are hidden. Network is absent rather than allow-listed — this provider has no proxy, no seccomp monitor and no snapshot. Needs WSL2 with <span className="mono">bwrap</span>.</p>}
              {(() => {
                const seatId = sandboxAgent || agent?.id || "";
                const row = data.sandboxes.find(s => s.agentId === seatId);
                const history = data.runs.filter(r => r.agentId === seatId && r.title.startsWith("Sandbox ·")).slice(0, 6);
                return <>
                  <div className="kv"><span>Workspace state</span><span className="push">{row ? <span className={`chip ${row.status === "READY" ? "ran" : row.status === "ERROR" ? "fault" : "idle"}`}><i />{row.status.toLowerCase()}</span> : <span className="chip idle"><i />not created</span>}<button className="icon-btn" title="Reset the per-agent workspace" disabled={writeBlocked || (busy || !["local-os", "wsl"].includes(data.sandbox.provider) || !seatId)} onClick={() => setAskDelete({ kind: "sandbox", id: seatId, name: `Sandbox · ${byId(seatId)?.name ?? "agent"}` })}><RotateCcw size={14} /></button></span></div>
                  {history.length > 0 && <div className="rows">{history.map(r => <button className="row" key={r.id} onClick={() => setDialog(r)}><span className="row-face"><Cpu size={14} /></span><span className="row-main"><strong>{r.title}</strong><span>{r.summary}</span></span><span className="row-side"><State status={r.status} /><time>{clock(r.startedAt)}</time></span></button>)}</div>}
                </>;
              })()}
              {!data.agents.length && <p className="hint">No seat exists yet, so there is nothing to run this as. <button disabled={writeBlocked} type="button" className="ghost" onClick={() => setDialog("agent")}>Create a seat</button></p>}
              {sandboxResult && <div className="code" style={{ marginTop: 12 }}><div className="code-bar"><span className="code-lang">{sandboxResult.ok ? "output" : "refused"}</span><CopyBtn text={sandboxResult.ok ? sandboxResult.output ?? "" : sandboxResult.error ?? ""} label="Copy" /></div><pre><code>{sandboxResult.ok ? sandboxResult.output : sandboxResult.error}</code></pre></div>}
              <p className="hint">Every command is stored as a real run with its step and audit event. A shell is a high-risk tool; this sandbox reduces blast radius but shares the host kernel. {data.sandbox.provider === "wsl" ? "Your Linux home and Windows profile are hidden; network is absent rather than allow-listed." : "Credentials are denied by path; network starts with an empty allowlist."}</p>
            </div>
          </div>
          <div className={toolsTab === "channels" ? "tool-surface" : "is-hidden"}>
            <p className="hint">A finished run or a pending approval can be posted to Slack or any HTTPS endpoint. The target URL is stored server-side and only its host is shown here. A channel attached to an organisation also accepts inbound work at its token URL; a workspace-wide channel is outbound only.</p>
            <div className="stack"><div className="block">
              <h3>Add a channel</h3>
              <div className="field"><label htmlFor="ch-name">Name</label><input disabled={writeBlocked} id="ch-name" maxLength={60} placeholder="Ops room" value={channelForm.name} onChange={e => setChannelForm({ ...channelForm, name: e.target.value })} /></div>
              <div className="field"><label htmlFor="ch-kind">Kind</label><select disabled={writeBlocked} id="ch-kind" value={channelForm.kind} onChange={e => setChannelForm({ ...channelForm, kind: e.target.value })}><option value="webhook">Webhook · generic JSON</option><option value="slack">Slack · incoming webhook</option><option value="teams">Teams · incoming webhook</option><option value="telegram">Telegram · bot API</option><option value="email">Email · SMTP out, webhook in</option></select></div>
              {channelForm.kind === "telegram"
                ? <>
                  <div className="field"><label htmlFor="ch-target">Chat id</label><input disabled={writeBlocked} id="ch-target" placeholder="-1001234567890 or @channelname" value={channelForm.target} onChange={e => setChannelForm({ ...channelForm, target: e.target.value })} /><span className="hint">A numeric chat id or @channelname. Set the webhook secret to this channel&apos;s inbound token when you call setWebhook.</span></div>
                  <div className="field"><label htmlFor="ch-cred">Bot token (vault)</label><select disabled={writeBlocked} id="ch-cred" value={channelForm.credentialLabel} onChange={e => setChannelForm({ ...channelForm, credentialLabel: e.target.value })}><option value="">Choose a vault credential…</option>{data.credentials.map(c => <option key={c.id} value={c.label}>{c.label}</option>)}</select><span className="hint">Seal the bot token in the vault first; the row stores only the label.</span></div>
                </>
                : channelForm.kind === "email"
                  ? <>
                    <div className="field"><label htmlFor="ch-target">Recipient</label><input disabled={writeBlocked} id="ch-target" placeholder="owner@example.com" value={channelForm.target} onChange={e => setChannelForm({ ...channelForm, target: e.target.value })} /><span className="hint">The mailbox reports and the digest go to. Inbound briefs arrive at /api/channels/email-inbound from an inbound-parse provider, signed with this channel&apos;s inbound token, from a sender on the credential&apos;s allow-list.</span></div>
                    <div className="field"><label htmlFor="ch-cred">SMTP envelope (vault)</label><select disabled={writeBlocked} id="ch-cred" value={channelForm.credentialLabel} onChange={e => setChannelForm({ ...channelForm, credentialLabel: e.target.value })}><option value="">Choose a vault credential…</option>{data.credentials.map(c => <option key={c.id} value={c.label}>{c.label}</option>)}</select><span className="hint">A JSON credential: {"{"} host, port, user, pass, fromAddress, implicitTls?, allowedSenders? {"}"}. Sealed in the vault; the row stores only the label.</span></div>
                  </>
                  : <div className="field"><label htmlFor="ch-target">Target URL</label><input disabled={writeBlocked} id="ch-target" type="url" placeholder="https://hooks.slack.com/services/…" value={channelForm.target} onChange={e => setChannelForm({ ...channelForm, target: e.target.value })} /><span className="hint">https only, public address, no credentials in the URL. Slack and Teams incoming webhooks work as-is.</span></div>}
              <div className="field"><label htmlFor="ch-team">Organisation (optional)</label><select disabled={writeBlocked} id="ch-team" value={channelForm.teamId} onChange={e => setChannelForm({ ...channelForm, teamId: e.target.value })}><option value="">Workspace-wide · outbound only</option>{data.teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
              <button className="primary" disabled={writeBlocked || (busy || !channelRevealContext || !channelForm.name.trim() || !channelForm.target.trim())} onClick={async () => {
                const ticket = newRevealTicket(channelRevealContext), submitted = channelForm;
                if (!ticket) return;
                setChannelReveal(current => beginSecretReveal(current, ticket));
                const r = await act("createChannel", { name: submitted.name, kind: submitted.kind, target: submitted.target, teamId: submitted.teamId || undefined, ...(submitted.kind === "telegram" || submitted.kind === "email" ? { credentialLabel: submitted.credentialLabel } : {}) }, "Channel saved");
                setChannelReveal(current => completeSecretReveal(current, ticket, r?.channelId && r?.token ? { id: String(r.channelId), token: String(r.token) } : undefined));
                if (r) setChannelForm(current => current === submitted ? { name: "", kind: "webhook", target: "", teamId: submitted.teamId, credentialLabel: "" } : current);
              }}>Save channel</button>
              {channelOutput && <div className="code" style={{ marginTop: 12 }}>
                <div className="code-bar"><span className="code-lang">inbound URL</span><CopyBtn text={`${origin}/api/channels/${channelOutput.token}`} label="Copy URL" /><button className="copy-btn" type="button" onClick={() => { document.getElementById("ch-name")?.focus({ preventScroll: true }); setChannelReveal(current => hideSecretReveal(current, channelRevealContext)); }}>Hide URL</button></div>
                <pre><code>{origin}/api/channels/{channelOutput.token}</code></pre>
                <p className="hint">Copy now. Hiding this or leaving the Channels view discards this display.</p>
              </div>}
            </div></div>
            <h2 className="pane-h2">Configured<span className="mono">{data.channels.length}</span></h2>
            {data.channels.length ? <div className="rows">{data.channels.map(c => <div className="row" key={c.id}>
              <span className="row-face"><Webhook size={15} /></span>
              <span className="row-main"><strong>{c.name}<span className="mono">{c.kind}</span></strong><span>{c.targetHost} · {c.teamId ? data.teams.find(t => t.id === c.teamId)?.name ?? "organisation removed" : "workspace-wide"} · {c.delivered} delivered · {c.failed} failed</span><span className="row-when">{c.lastDeliveryAt ? `last ${stamp(c.lastDeliveryAt)} · ${c.lastStatus}${c.lastError ? ` · ${c.lastError}` : ""}` : "no delivery yet"}{c.lastInboundAt ? ` · inbound ${stamp(c.lastInboundAt)}` : ""}</span></span>
              <span className="row-side"><span className={`chip ${c.enabled ? "ran" : "idle"}`}><i />{c.enabled ? "enabled" : "disabled"}</span></span>
              <span className="row-actions">
                <button className="ghost" disabled={writeBlocked || busy} onClick={async () => { const r = await act("testChannel", { channelId: c.id }); const d = r?.delivered as { ok?: boolean; detail?: string } | undefined; if (d) setToast(d.ok ? "Test delivered." : `Test failed: ${d.detail ?? "unknown"}`); }}><Play size={14} />Test</button>
                <button className="icon-btn" title={c.enabled ? "Disable" : "Enable"} disabled={writeBlocked || busy} onClick={() => act("updateChannel", { channelId: c.id, enabled: !c.enabled }, c.enabled ? "Channel disabled" : "Channel enabled")}>{c.enabled ? <Pause size={15} /> : <Play size={15} />}</button>
                <button className="icon-btn" title="Delete" disabled={writeBlocked || busy} onClick={() => setAskDelete({ kind: "channel", id: c.id, name: c.name })}><Trash2 size={15} /></button>
              </span>
            </div>)}</div> : <div className="blank"><h3>No channel yet</h3><p>Add a Slack incoming webhook or any HTTPS endpoint. Delivery is best-effort and every attempt is recorded.</p></div>}
            <h2 className="pane-h2">Recent deliveries<span className="mono">{data.channelDeliveries.length}</span></h2>
            {data.channelDeliveries.length ? <div className="rows">{data.channelDeliveries.slice(0, 12).map(d => <div className="row" key={d.id}>
              <span className="row-face"><ArrowUpRight size={14} /></span>
              <span className="row-main"><strong>{data.channels.find(c => c.id === d.channelId)?.name ?? "deleted channel"}<span className="mono">{d.direction}</span></strong><span>{d.event} · {d.detail}</span></span>
              <span className="row-side"><span className={`chip ${d.status === "DELIVERED" ? "ran" : d.status === "FAILED" ? "fault" : "waiting"}`}><i />{d.status.toLowerCase()}</span><time className="mono">{stamp(d.createdAt)}</time></span>
            </div>)}</div> : <div className="blank"><h3>No deliveries recorded</h3><p>Test a channel or finish a run; each attempt becomes a row here.</p></div>}

            {ownerWriteBlocked && !writeBlocked && <p className="hint">Only the workspace owner can manage native channel credentials.</p>}
            <h2 className="pane-h2">Native Slack app<span className="mono">spec 35</span></h2>
            <p className="hint">A Slack app mapped to one organisation: @-mentions brief it through the same durable queue as triggers, and the report is posted back into the mention&apos;s thread. The bot token and signing secret are sealed together; the events URL for the app is <code>{origin || "this-server"}/api/channels/slack</code>.</p>
            <div className="stack"><div className="block">
              <div className="field"><label htmlFor="sl-name">Connection name</label><input disabled={ownerWriteBlocked} id="sl-name" maxLength={60} placeholder="Hex Labs slack" value={slackForm.name} onChange={e => setSlackForm({ ...slackForm, name: e.target.value })} /></div>
              <div className="field"><label htmlFor="sl-org">Organisation</label><select disabled={ownerWriteBlocked} id="sl-org" value={slackForm.teamId || data.teams[0]?.id || ""} onChange={e => setSlackForm({ ...slackForm, teamId: e.target.value })}>{data.teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
              <div className="field"><label htmlFor="sl-ext">Slack team id</label><input disabled={ownerWriteBlocked} id="sl-ext" maxLength={60} placeholder="T0XXXXXXX" value={slackForm.externalId} onChange={e => setSlackForm({ ...slackForm, externalId: e.target.value })} /></div>
              <div className="field"><label htmlFor="sl-bot">Bot token</label><input disabled={ownerWriteBlocked} id="sl-bot" type="password" maxLength={200} value={slackForm.botToken} onChange={e => setSlackForm({ ...slackForm, botToken: e.target.value })} /><span className="hint">Sealed with AES-256-GCM; never returned.</span></div>
              <div className="field"><label htmlFor="sl-sign">Signing secret</label><input disabled={ownerWriteBlocked} id="sl-sign" type="password" maxLength={200} value={slackForm.signingSecret} onChange={e => setSlackForm({ ...slackForm, signingSecret: e.target.value })} /></div>
              <div className="field"><label htmlFor="sl-senders">Allowed senders<span className="mono">Slack member ids, comma-separated</span></label><input disabled={ownerWriteBlocked} id="sl-senders" maxLength={600} value={slackForm.allowedSenders} onChange={e => setSlackForm({ ...slackForm, allowedSenders: e.target.value })} /><span className="hint">The identity boundary: a sender not listed is refused, never briefed.</span></div>
              <button className="primary" disabled={ownerWriteBlocked || (busy || !slackForm.name.trim() || !slackForm.externalId.trim() || !slackForm.botToken.trim() || !slackForm.signingSecret.trim())} onClick={async () => { if (await act("createChannelConnection", { kind: "slack", name: slackForm.name, botToken: slackForm.botToken, signingSecret: slackForm.signingSecret, externalId: slackForm.externalId, teamId: slackForm.teamId || data.teams[0]?.id, allowedSenders: slackForm.allowedSenders.split(",").map(s => s.trim()).filter(Boolean) }, "Slack connection sealed")) setSlackForm({ name: "", botToken: "", signingSecret: "", externalId: "", teamId: "", allowedSenders: "" }); }}>Seal connection</button>
            </div></div>
            {data.slackConnections.length ? <div className="rows">{data.slackConnections.map(c => <div className="row" key={c.id}>
              <span className="row-face"><Webhook size={15} /></span>
              <span className="row-main"><strong>{c.name}</strong><span>{c.kind} · team {c.externalId || "unmapped"} · {data.teams.find(t => t.id === c.teamId)?.name ?? "no org"} · {c.allowedSenders.length} allowed sender(s)</span><span className="row-when">{c.lastEventAt ? `last event ${ago(c.lastEventAt)} ago` : "no events yet"} · created {stamp(c.createdAt)}</span></span>
              <span className="row-side"><span className={`chip ${c.enabled ? "ran" : "idle"}`}><i />{c.enabled ? "enabled" : "off"}</span></span>
              <span className="row-actions"><button className="icon-btn" title="Revoke connection" aria-label="Revoke Slack connection" disabled={ownerWriteBlocked || busy} onClick={() => setAskDelete({ kind: "channelConnection", id: c.id, name: `Slack · ${c.name}` })}><Trash2 size={15} /></button></span>
            </div>)}</div> : <div className="blank"><h3>No Slack app connected</h3><p>The webhook channels above already deliver reports out; a Slack app adds @-mention briefs in. Nothing connects until the secrets are sealed here.</p></div>}
          </div>
          <div className={toolsTab === "mcp" ? "tool-surface" : "is-hidden"}>
            {data.agents.length ? <div className="stack"><div className="block">
              <div className="field"><label htmlFor="mcp-agent">Seat</label><select disabled={writeBlocked} id="mcp-agent" value={mcpAgent || data.agents[0]?.id || ""} onChange={e => { setMcpAgent(e.target.value); setMcpCheck({}); setMcpResult(null); }}>{data.agents.map(a => <option key={a.id} value={a.id}>{a.name} — {a.role}</option>)}</select></div>
              <p className="hint">Discovery runs against every http server configured on this seat (Agent › Capabilities › MCP servers) and reports what it actually exposes, with the risk class each server declared.</p>
              <button className="primary" disabled={writeBlocked || (busy || !data.agents.some(a => a.capabilities.mcpServers?.length))} onClick={async () => { const r = await act("checkMcp", { agentId: mcpAgent || data.agents[0]?.id }); if (r) setMcpCheck(r.servers ?? {}); }}>Discover tools</button>
            </div></div> : null}
            {(() => { const checks = mcpCheck.servers ?? []; return checks.length ? <div className="rows">{checks.map(c => <div className="row" key={c.name}>
              <span className="row-face"><Link2 size={15} /></span>
              <span className="row-main"><strong>{c.name}</strong><span>{c.tools.length} tool(s) exposed</span><span className="row-when">{c.tools.map(t => `${t.name.replace(/^mcp:[^:]+:/, "")} (${t.risk.toLowerCase()})`).join(" · ")}</span></span>
              <span className="row-side"><span className={`chip ${c.reachable ? "ran" : "fault"}`}><i />{c.reachable ? "reachable" : "unreachable"}</span></span>
            </div>)}{!checks.some(c => c.reachable) && <div className="blank"><h3>None reachable</h3><p>{checks.map(c => c.error ?? "unreachable").join(" · ") || "No http server is configured on this seat."}</p></div>}</div> : null; })()}
            {mcpCount ? <div className="rows">{data.agents.flatMap(a => (a.capabilities.mcpServers ?? []).map((srv, i) => <div className="row" key={`${a.id}-${i}`}>
              <span className="row-face"><Settings2 size={15} /></span>
              <span className="row-main"><strong>{srv.name || "unnamed"}</strong><span>{a.name} · {srv.transport}{srv.url ? ` · ${srv.url}` : ""}{srv.credential ? ` · vault: ${srv.credential}` : ""}</span></span>
              <span className="row-side"><span className={`chip ${srv.transport === "http" ? "waiting" : "idle"}`}><i />{srv.transport === "http" ? "http · callable" : "no transport"}</span></span>
            </div>))}</div> : !mcpCheck.servers && <div className="blank"><h3>No server configured</h3><p>Add one in Agent › Capabilities with a streamable-http URL. Discovery classifies each tool the server exposes; an unannotated tool counts as a write and asks first.</p></div>}
            {(() => {
              const checks = mcpCheck.servers ?? [];
              const tools = checks.flatMap(c => c.tools.map(t => ({ ...t, server: c.name })));
              if (!tools.length) return null;
              const selected = tools.find(t => t.name === mcpRunName) ?? tools[0];
              return <div className="stack"><div className="block">
                <div className="field"><label htmlFor="mcp-run-tool">Run a discovered tool</label><select disabled={writeBlocked} id="mcp-run-tool" value={selected.name} onChange={e => setMcpRunName(e.target.value)}>{tools.map(t => <option key={t.name} value={t.name}>{t.name.replace(/^mcp:[^:]+:/, "")} · {t.risk.toLowerCase()} · {t.server}</option>)}</select></div>
                <div className="field"><label htmlFor="mcp-run-args">Arguments<span className="mono">JSON</span></label><textarea disabled={writeBlocked} id="mcp-run-args" rows={3} maxLength={20000} value={mcpRunArgs} onChange={e => setMcpRunArgs(e.target.value)} /></div>
                <p className="hint">The policy gateway decides every call and writes an audit row either way: a READ executes; a write or external reach returns the rule as the tool&apos;s answer — a button cannot approve a write.</p>
                <button className="primary" disabled={writeBlocked || busy} onClick={async () => { let parsed = {}; try { parsed = JSON.parse(mcpRunArgs || "{}"); } catch { setToast("The arguments are not valid JSON."); return; } const r = await act("runMcpTool", { agentId: mcpAgent || data.agents[0]?.id, server: selected.server, tool: selected.name.split(":").slice(2).join(":"), args: parsed }); if (r) setMcpResult(r as typeof mcpResult); }}>Run through the gateway</button>
              </div></div>;
            })()}
            {mcpResult && <div className="code"><div className="code-bar"><span className="code-lang">tool result · {mcpResult.decision ?? "—"}</span></div><pre><code>{mcpResult.output ?? mcpResult.rule ?? ""}</code></pre></div>}
          </div>

          <div className={toolsTab === "vault" ? "tool-surface" : "is-hidden"}>
            {!data.toolPolicy.credentialKeyConfigured && <p className="pane-note">CREDENTIAL_ENCRYPTION_KEY is not set on this server, so nothing can be stored yet — the vault refuses to write plaintext secrets. Generate one with <code>openssl rand -hex 32</code>.</p>}
            <div className="stack"><div className="block">
              <div className="field"><label htmlFor="cred-label">Label</label>{ownerWriteBlocked && !writeBlocked && <span className="hint">Only the workspace owner can save or remove credentials.</span>}<input disabled={ownerWriteBlocked} id="cred-label" maxLength={80} placeholder="github-pat · slack-bot · openrouter" value={credForm.label} onChange={e => setCredForm({ ...credForm, label: e.target.value })} /><span className="hint">Re-saving a label rotates the secret in place; MCP servers point at this label, never at the value.</span></div>
              <div className="field"><label htmlFor="cred-kind">Kind</label><select disabled={ownerWriteBlocked} id="cred-kind" value={credForm.kind} onChange={e => setCredForm({ ...credForm, kind: e.target.value })}><option value="api">api</option><option value="bearer">bearer</option><option value="basic">basic</option></select></div>
              <div className="field"><label htmlFor="cred-secret">Secret</label><input disabled={ownerWriteBlocked} id="cred-secret" type="password" maxLength={4000} value={credForm.secret} onChange={e => setCredForm({ ...credForm, secret: e.target.value })} /><span className="hint">Sealed with AES-256-GCM before it is stored. There is no read endpoint — a saved value never comes back out.</span></div>
              <button className="primary" disabled={ownerWriteBlocked || (busy || !credForm.label.trim() || !credForm.secret.trim())} onClick={async () => { if (await act("saveCredential", credForm, `Credential “${credForm.label}” sealed`)) setCredForm({ label: "", kind: "api", secret: "" }); }}>Seal credential</button>
            </div></div>
            <h2 className="pane-h2">Stored<span className="mono">{data.credentials.length}</span></h2>
            {data.credentials.length ? <div className="rows">{data.credentials.map(c => <div className="row" key={c.id}>
              <span className="row-face"><ShieldCheck size={15} /></span>
              <span className="row-main"><strong>{c.label}</strong><span>{c.kind} · saved by {c.createdBy}{c.lastUsedAt ? ` · last used ${ago(c.lastUsedAt)} ago` : " · never used"}</span></span>
              <span className="row-side"><span className="chip ran"><i />sealed</span></span>
              <span className="row-actions"><button className="icon-btn" title="Delete credential" disabled={ownerWriteBlocked || busy} onClick={() => setAskDelete({ kind: "credential", id: c.label, name: c.label })}><Trash2 size={15} /></button></span>
            </div>)}</div> : <div className="blank"><h3>The vault is empty</h3><p>Save a secret above and point an MCP server&apos;s credential field at its label. The value is resolved at call time, server-side only.</p></div>}
          </div>

          <div className={toolsTab === "skills" ? "tool-surface" : "is-hidden"}>
            <div className="stack"><div className="block">
              <div className="field"><label htmlFor="skill-name">Name</label><input disabled={writeBlocked} id="skill-name" maxLength={120} placeholder="Weekly release note" value={skillForm.name} onChange={e => setSkillForm({ ...skillForm, name: e.target.value })} /></div>
              <div className="field"><label htmlFor="skill-desc">Description</label><input disabled={writeBlocked} id="skill-desc" maxLength={300} placeholder="How this org writes its release notes" value={skillForm.description} onChange={e => setSkillForm({ ...skillForm, description: e.target.value })} /></div>
              <div className="field"><label htmlFor="skill-instr">Instructions</label><textarea disabled={writeBlocked} id="skill-instr" rows={5} maxLength={4000} placeholder="A record of how to work — data the seat weighs, never authority beyond its own grants." value={skillForm.instructions} onChange={e => setSkillForm({ ...skillForm, instructions: e.target.value })} /></div>
              <div className="field"><label htmlFor="skill-tools">Tool grants<span className="mono">comma-separated</span></label><input disabled={writeBlocked} id="skill-tools" maxLength={400} placeholder="web_fetch, calc" value={skillForm.toolGrants} onChange={e => setSkillForm({ ...skillForm, toolGrants: e.target.value })} /><span className="hint">Effective grants are skill ∩ seat — a tool the seat does not hold stays unusable.</span></div>
              <button className="primary" disabled={writeBlocked || (busy || !skillForm.name.trim() || !skillForm.instructions.trim())} onClick={async () => { if (await act("saveSkill", { ...skillForm, toolGrants: skillForm.toolGrants.split(",").map(t => t.trim()).filter(Boolean) }, "Skill saved as v1")) setSkillForm({ name: "", description: "", instructions: "", toolGrants: "" }); }}>Save skill</button>
            </div></div>
            <h2 className="pane-h2">Saved skills<span className="mono">{data.skills.length}</span></h2>
            {data.skills.length ? <div className="rows">{data.skills.map(s => <div className="row" key={s.id}>
              <span className="row-face"><BookOpen size={15} /></span>
              <span className="row-main"><strong>{s.name}</strong><span>{s.scope} · v{s.currentVersion} · {s.versions} version(s) · grants: {s.toolGrants.join(", ") || "none"}</span><span className="row-when">{s.description || s.instructions.slice(0, 120)}</span></span>
              <span className="row-side"><span className={`chip ${s.status === "active" ? "ran" : s.status === "draft" ? "waiting" : "idle"}`}><i />{s.status === "draft" ? "draft · under review" : s.status}{s.uses > 0 ? ` · used ${s.uses}×` : ""}</span></span>
              <span className="row-actions">
                {s.status === "draft" && <button className="ghost" disabled={writeBlocked || busy} onClick={async () => { if (await act("activateSkill", { skillId: s.id }, "Skill activated — it reaches prompts now")) setToast("Activated. A draft never reaches a prompt until a person says so."); }}><Play size={14} />Activate</button>}
                {s.status === "active" && <button className="ghost" disabled={writeBlocked || busy} onClick={() => act("pauseSkill", { skillId: s.id }, "Skill back to draft — out of every prompt")}>Unpublish</button>}
                <button className="ghost" disabled={writeBlocked || busy} onClick={async () => { const r = await act("updateSkill", { skillId: s.id, instructions: s.instructions, toolGrants: s.toolGrants, notes: "edited from the board" }, `Skill re-versioned`); const v = r?.version as number | undefined; if (v) setToast(`Skill is now v${v}; history is immutable.`); }}><Pencil size={14} />Edit</button>
                <button className="ghost" onClick={async () => { try { await navigator.clipboard.writeText(skillExport({ ...s, version: s.currentVersion })); setToast("Markdown + frontmatter copied"); } catch { setToast("Copy failed"); } }}><Copy size={14} />Export</button>
                <button className="icon-btn" title="Delete skill" disabled={writeBlocked || busy} onClick={() => setAskDelete({ kind: "skill", id: s.id, name: s.name })}><Trash2 size={15} /></button>
              </span>
            </div>)}</div> : <div className="blank"><h3>No skills yet</h3><p>A skill is a portable record: instructions plus tool grants, versioned on every edit, importable from Markdown with frontmatter.</p></div>}
          </div>
        </div>}

        {pane === "research" && <ResearchPane
        key={JSON.stringify([draftScope, draftGeneration, (data.research.projects.find(p => p.id === researchId) ?? data.research.projects[0])?.id ?? null])}
        projects={data.research.projects}
        sources={data.research.sources}
        findings={data.research.findings}
        agents={data.agents}
        teams={data.teams}
        projectId={researchId}
        onSelect={id => setResearchId(id)}
        busy={busy}
        act={act}
        notify={setToast}
        onAskDelete={(id, name) => setAskDelete({ kind: "research", id, name })}
        onNew={() => setDialog("research")}
      />}

      {pane === "settings" && <div className="pane">
          <div className="pane-head"><div><p>What this workspace is, and exactly what it cannot do.</p></div></div>
          <div className="stack">
            <div className={`block ${settingsTab !== "workspace" ? "is-hidden" : ""}`}>
              <h2>Workspace</h2><p>{data.identity.signedIn ? "Settings for your current signed-in workspace." : "Your personal space, identified by a browser cookie."}</p>
              <div className="field"><label htmlFor="ws">Name</label><input disabled={writeBlocked} id="ws" key={data.workspace.name} defaultValue={data.workspace.name} maxLength={60} onBlur={e => { const name = e.target.value.trim(); if (name && name !== data.workspace.name) void act("renameWorkspace", { name }, "Workspace renamed"); }} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} /><span className="hint">{writeBlocked ? "Only an operator or owner can rename this workspace." : "Edit and press Enter or click away to save."}</span></div>
              <div className="field"><label htmlFor="tz">Time zone</label><select disabled={writeBlocked} id="tz" value={data.workspace.timezone} onChange={e => act("updateWorkspace", { timezone: e.target.value }, "Time zone saved")}>{[...new Set([data.workspace.timezone, ...zones])].map(z => <option key={z}>{z}</option>)}</select><span className="hint">Applied when a routine is saved.</span></div>
              <div className="field"><label>Retention (spec 47)<span className="mono">days: blank inherits deployment default, 0 keeps forever</span></label>
                <input disabled={writeBlocked} aria-label="Events retention days" type="number" min={0} max={RETENTION_MAX_DAYS} step={1} placeholder="events" value={retentionForm.events} onChange={e => setRetentionForm({ events: e.target.value, usage: retentionForm.usage })} />
                <input disabled={writeBlocked} aria-label="Usage retention days" type="number" min={0} max={RETENTION_MAX_DAYS} step={1} placeholder="usage" value={retentionForm.usage} onChange={e => setRetentionForm({ events: retentionForm.events, usage: e.target.value })} />
                <span className="hint">The worker&apos;s sweep reads these first; env is only the fallback. Deletion is irreversible — events and usage only, never messages, runs or memories.</span></div>
              <button className="ghost" type="button" disabled={writeBlocked || busy} onClick={() => {
                const parsed = parseRetentionForm(retentionForm);
                if (!parsed.ok) { setToast(parsed.error); return; }
                void act("updateRetention", parsed.value, "Retention saved");
              }}>Save retention</button>
              <div className="field"><label>Push notifications (spec 56)</label><span className="push">{pushState === null ? <span className="hint">checking…</span> : !pushState.configured ? <span className="hint mono">unconfigured — set PUSH_VAPID_PUBLIC_KEY/_PRIVATE_KEY</span> : <button className="ghost" type="button" disabled={writeBlocked || busy} onClick={() => void enablePush()}>Enable push on this device</button>}</span></div>
              <div className="field"><label>Restore from a full export (spec 51)</label>
                <a className="ghost" href={`/api/export?mode=full&workspace=${encodeURIComponent(data.workspace.id)}`} download>Export full JSON</a>
                <input type="file" accept="application/json" aria-label="Import file" aria-describedby="restore-availability-hint" disabled={writeBlocked || (busy || !restoreAvailability.available)} onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void restoreWorkspaceFile(f); }} />
                <span className="hint" id="restore-availability-hint">{restoreAvailability.reason} JSON exports contain supported records, not a full backup; message text may be private. No attachment bytes, channels, triggers, vault credentials or sessions are restored. Files must be re-uploaded. Audit-only files are refused. Restore limit: 32 MiB.</span>
                {restoreNotice && <p className="hint" role="status">{restoreNotice}</p>}</div>
              <div className="field"><label htmlFor="creator">Creator seat</label><select id="creator" value={data.workspace.creatorAgentId ?? ""} disabled={writeBlocked || busy} onChange={e => act("assignCreator", { agentId: e.target.value || null }, e.target.value ? `${byId(e.target.value)?.name} may now found organisations` : "Creator designation cleared")}>
                <option value="">None designated · any seat may propose an organisation</option>
                {data.agents.map(a => <option key={a.id} value={a.id}>{a.name} — {a.role}</option>)}
              </select><span className="hint">With a creator seat chosen, only that seat may found an organisation on its own behalf; an organisation&rsquo;s own lead may add seats inside it. You can always create one yourself.</span></div>
              <div className="account">
                <h3>Account</h3>
                {data.identity.signedIn
                  ? <div className="kv"><span>{data.identity.signedIn.name}{data.identity.signedIn.email ? ` · ${data.identity.signedIn.email}` : ""}</span><span className="push"><span className={`chip ${data.identity.signedIn.role === "owner" ? "ran" : "idle"}`}><i />{data.identity.signedIn.role}</span></span></div>
                  : <p className="hint">{data.auth.providers.length ? "This browser is on an anonymous cookie session. Sign in to become a person on record." : "Identified by a browser cookie — no sign-in provider is configured on this server, so the cookie is the whole identity."}</p>}
                {data.auth.requireSignin && data.identity.signedIn && (data.identity.workspaces?.length ?? 0) > 1 && <div className="field">
                  <label htmlFor="active-workspace">Active workspace</label>
                  <select id="active-workspace" value={selectedWorkspace} disabled={busy} onChange={e => setWorkspaceChoice(e.target.value)}>
                    {data.identity.workspaces.map(w => <option key={w.id} value={w.id}>{w.name} · {w.role}{w.paused ? " · paused" : ""}{w.id === data.workspace.id ? " · current" : ""}</option>)}
                  </select>
                  <button type="button" className="ghost" disabled={busy || !selectedWorkspace || selectedWorkspace === data.workspace.id} onClick={() => void switchWorkspace(selectedWorkspace)}>Open selected workspace</button>
                  <span className="hint">Switching reloads this tab; unsent drafts are not carried into the other workspace. Existing work and other browser sessions are not moved. If another tab changed the selection, refresh before taking an action.</span>
                </div>}
                {data.auth.providers.map(p => <a key={p.name} className="primary solid" href={`/api/auth/start?provider=${encodeURIComponent(p.name)}`}>Sign in with {p.label}<ArrowRight size={14} /></a>)}
                {!data.identity.signedIn && data.auth.incomplete.length > 0 && <p className="hint mono">{data.auth.incomplete.map(i => `${i.name}: set ${i.missing.join(", ")}`).join(" · ")}</p>}
                {data.identity.signedIn && <button className="ghost" type="button" disabled={busy} onClick={async () => { clearDraftSession(); await fetch("/api/auth/signout", { method: "POST" }); window.location.reload(); }}>Sign out</button>}
                {data.identity.signedIn?.role === "owner" && data.identity.people.length > 0 && <div className="people">
                  <h4>People</h4>
                  {data.identity.people.map(p => <div className="kv" key={p.id}>
                    <span>{p.name}{p.email ? ` · ${p.email}` : ""}</span>
                    <span className="mono">{p.sessions} live session{p.sessions === 1 ? "" : "s"}</span>
                    <span className="push">
                      <select className="mono" value={p.role === "member" ? "operator" : p.role} disabled={writeBlocked || (busy || p.role === "owner")} onChange={e => void act("setPersonRole", { userId: p.id, role: e.target.value }, "Role updated")}>{["owner", "operator", "viewer"].map(r => <option key={r} value={r}>{r}</option>)}</select>
                      {p.role !== "owner" && <button className="ghost" type="button" disabled={writeBlocked || busy} onClick={() => void act("removePerson", { userId: p.id }, "Removed; their sessions ended")}>remove</button>}
                    </span>
                  </div>)}
                </div>}
              </div>
            </div>
            <div className={`block ${settingsTab !== "models" ? "is-hidden" : ""}`}>
              <h2>Model providers</h2><p>Configured on the server in <span className="mono">.env.local</span>. A key never reaches the browser.</p>
              {data.profiles.map(p => <div className="kv" key={p.name}><span>{p.label}</span><span className="mono" style={{ fontSize: 12, color: "var(--ink-2)" }}>{p.model}</span><span className="push"><span className={`chip ${p.configured ? "ran" : "idle"}`}><i />{p.configured ? "ready" : "no key"}</span></span></div>)}
              <hr />
              <div className="meter-block">
                <div className="kv"><span>Calls today</span><span className="push mono">{callsToday} of {data.limits.dailyModelCalls || "no limit"}</span></div>
                {data.limits.dailyModelCalls > 0 && <div className="meter" role="img" aria-label={`${callsToday} of ${data.limits.dailyModelCalls} model calls used today`}><i style={{ width: `${Math.min(100, (callsToday / data.limits.dailyModelCalls) * 100)}%` }} /></div>}
              </div>
              {data.limits.usage.length ? data.limits.usage.map(u => <div className="kv" key={u.provider}><span>{data.profiles.find(p => p.name === u.provider)?.label ?? u.provider}</span><span className="push mono">{u.inputTokens} in · {u.outputTokens} out {u.estimated ? <span style={{ color: "var(--ink-3)" }}>est.</span> : <span style={{ color: "var(--ink-3)" }}>reported</span>}{u.costUsd !== null && u.costUsd !== undefined ? ` · ${u.costUsd < 1 ? Math.round(u.costUsd * 1000) / 10 + "¢" : "$" + Math.round(u.costUsd * 100) / 100}` : <span style={{ color: "var(--ink-3)" }}>unpriced</span>}</span></div>) : <div className="kv"><span>No model calls recorded today</span></div>}
              {data.limits.usage.length > 0 && <div className="kv"><span>Today, all providers</span><span className="push mono">{data.limits.pricingConfigured ? (data.limits.todayCostUsd < 1 ? Math.round(data.limits.todayCostUsd * 1000) / 10 + "¢" : "$" + Math.round(data.limits.todayCostUsd * 100) / 100) : "unpriced — set <NAME>_PRICE_IN/_PRICE_OUT"}</span></div>}
            </div>
            <div className={`block ${settingsTab !== "registry" ? "is-hidden" : ""}`}>
              <h2>Agent registry</h2><p>Every seat the server has, with exact run, routine and pending counts from SQL — not the board’s 60-row window. A pending approval is a human decision, not a failure. Built-in grants are static, not a count of runtime tools; team access, permission mode, Tool loop, search and MCP apply separately.</p>
              <div className="field"><label htmlFor="registry-filter">Filter</label><input id="registry-filter" placeholder="name, role, team, status, provider" value={registryQuery} onChange={e => setRegistryQuery(e.target.value)} /><span className="hint">{registryRows.length} of {data.registry.length} seats.</span></div>
              <p><a className="ghost" href={`/api/export?workspace=${encodeURIComponent(data.workspace.id)}`} download>Export audit JSON</a> <span className="hint">Runs, steps, events, approvals, delegations, memory and channel status. Message bodies, channel targets/tokens, keys and agent instructions are excluded.</span></p>
              {registryRows.length ? <div className="rows">{registryRows.map(r => <div className="row" key={r.id}>
                <span className="row-face"><ShieldCheck size={15} /></span>
                <span className="row-main"><strong>{r.name}<span className="mono">{r.permissionMode}</span></strong><span>{r.role} · {r.teamName ?? "bench"}{r.managerName ? ` · reports to ${r.managerName}` : ""} · {r.provider} · {r.tools} built-in grant{r.tools === 1 ? "" : "s"}</span><span className="row-when">{r.lastRunAt ? `last run ${stamp(r.lastRunAt)} · ${r.lastRunStatus}` : "no run recorded"} · {r.runCount} run{r.runCount === 1 ? "" : "s"} · {r.routineCount} routine{r.routineCount === 1 ? "" : "s"}</span></span>
                <span className="row-side"><span className={`chip ${r.status === "ACTIVE" ? "ran" : "idle"}`}><i />{r.status.toLowerCase()}</span>{r.pendingApprovals > 0 && <span className="chip waiting"><i />{r.pendingApprovals} pending</span>}</span>
              </div>)}</div> : <div className="blank"><h3>No seat matches</h3><p>Clear the filter or create an agent.</p></div>}
            </div>
            <div className={`block ${settingsTab !== "limits" ? "is-hidden" : ""}`}>
              <h2>What cannot run here</h2><p>Limits of this deployment, not switches for you to find.</p>
              <div className="kv"><span>Sign-in</span><span className="push"><span className={`chip ${data.identity.signedIn ? "ran" : "idle"}`}><i />{data.identity.signedIn ? `signed in as ${data.identity.signedIn.role}` : data.auth.providers.length ? `cookie session · ${data.auth.providers.map(p => p.label).join(", ")} available` : "cookie demo"}</span></span></div>
              <div className="kv"><span>Scheduler</span><span className="push"><span className={`chip ${data.scheduler.headline === "always-on" ? "ran" : data.scheduler.headline === "degraded" ? "fault" : "waiting"}`}><i />{data.scheduler.headline === "always-on" ? "always on" : data.scheduler.headline === "degraded" ? "went silent" : "runs on open"}</span></span></div>
              <div className="kv"><span>Tool connectors</span><span className="push"><span className="chip idle"><i />not configured</span></span></div>
              <div className="kv"><span>Computer / browser</span><span className="push"><span className={`chip ${data.sandbox.provider === "local-os" ? "waiting" : "idle"}`}><i />{data.sandbox.provider}{data.sandbox.provider === "local-os" ? " · shell only, no GUI" : ""}</span></span></div>
            </div>
          </div>
        </div>}
      </div>

      {!pane && agent && <>
        {!atBottom && <button className="jump" type="button" onClick={() => { const b = bodyRef.current; if (b) b.scrollTop = b.scrollHeight; setAtBottom(true); }}><ArrowDown size={14} />{activeTurn ? "Answering below" : "Latest reply"}</button>}
        {canCompose ? <form className="composer" onSubmit={submit} style={hue}>
          {branching && <div className="composer-files">
            <span className="chip waiting"><i />Re-asking earlier message</span>
            <button type="button" className="ghost" onClick={() => updateDraftAt(draftAddress, current => ({ ...current, branching: null }))}>Send as new message</button>
            <span className="composer-file-hint" id="branch-attachments-hint" role={branchAttachmentsBlocked ? "status" : undefined}>A re-ask cannot include attachments.{branchAttachmentsBlocked ? " Remove the queued files or choose Send as new message." : " Choose Send as new message to attach files."}</span>
          </div>}
          {pendingFiles.length > 0 && <div className="composer-files" role="group" aria-label="Queued attachments">{pendingFiles.map(f => <span className="attachment-chip" key={f.id}>
            <span>{f.name} · {Math.round(f.size / 1024)} KB</span>
            <button className="attachment-remove" type="button" aria-label={`Remove ${f.name} from draft`} title="Remove from this draft" onClick={e => {
              const button = e.currentTarget;
              const buttons = [...(button.closest(".composer-files")?.querySelectorAll<HTMLButtonElement>(".attachment-remove") ?? [])];
              const next = buttons[buttons.indexOf(button) + 1] ?? buttons[buttons.indexOf(button) - 1] ?? button.form?.querySelector<HTMLTextAreaElement>("textarea:not(:disabled)") ?? sheetRef.current;
              updateDraftAt(draftAddress, current => removeComposerAttachment(current, f.id));
              next?.focus({ preventScroll: true });
            }}><X size={14} aria-hidden="true" /></button>
          </span>)}</div>}
          <div className="composer-box">
            <textarea value={draft} rows={1} placeholder={agent.status === "ACTIVE" ? `Message ${agent.name}` : `${agent.name} is paused`} disabled={agent.status !== "ACTIVE"} aria-label={`Message ${agent.name}`} aria-describedby={branching ? "branch-attachments-hint" : undefined}
              onChange={e => { setDraft(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${Math.min(e.target.scrollHeight, 168)}px`; }}
              onKeyDown={submitComposerOnEnter} />
            {!activeTurn && <>
                <button className="icon-btn" type="button" title={branching ? "Re-asks cannot include attachments. Choose Send as new message." : "Attach files (images for a vision model, text for the prompt)"} disabled={busy || !!branching} onClick={() => document.getElementById("composer-files-input")?.click()}><Plus size={15} /></button>
                <button className="icon-btn" type="button" title={dictating ? "Stop dictation" : "Dictate — the transcript lands in the draft box for review"} disabled={busy && !dictating} onClick={() => void toggleDictation()}>{dictating ? <Square size={15} fill="currentColor" /> : <Mic size={15} />}</button>
                <input id="composer-files-input" type="file" multiple hidden disabled={!!branching} accept="image/png,image/jpeg,image/webp,image/gif,text/*,application/json,application/csv,application/xml" onChange={e => { void pickFiles(e.target.files); e.target.value = ""; }} />
              </>}
            <ComposerAction key={composerActionKey} running={!!activeTurn} disabled={busy || dictating || branchAttachmentsBlocked || !draft.trim() || agent.status !== "ACTIVE"}
              sendLabel="Send message" stopLabel="Stop this reply" stopTitle="Stop this reply; what has already arrived is kept" onStop={stop} />
          </div>
          <div className="composer-bar">
            <span className="fact">{answering ? <><b>{answering.label}</b><s>{answering.model}</s></> : <>no model key · local replies</>}</span>
            <span className="composer-note"><CircleHelp size={12} />{agent.capabilities.toolLoop ? "read-only tool loop on · no shell" : "no browser, files, or connectors"}</span>
            <span className="push mono">{draft.trim() ? <>{est(draft)} est. tokens</> : activeTurn ? <>Stop keeps what has arrived</> : <span className="only-wide">Enter sends · Shift+Enter newline</span>}</span>
          </div>
        </form> : <div className="composer" style={hue}><div className="composer-files"><span className="composer-file-hint" role="status">{composerBlockedReason}</span></div></div>}
      </>}

      {pane === "channel" && channel && briefLead && <>
        {!atBottom && <button className="jump" type="button" onClick={() => { const b = bodyRef.current; if (b) b.scrollTop = b.scrollHeight; setAtBottom(true); }}><ArrowDown size={14} />{activeTurn ? "Reporting below" : "Latest post"}</button>}
        {canCompose ? <form className="composer" onSubmit={submitBrief} style={hueOf(briefLead.id)}>
          {!briefReadiness.ready && <div className="composer-files">
            <span className="composer-file-hint" id="brief-readiness-hint" role="status">{briefReadiness.reason} You can keep a draft here.</span>
            <button className="ghost" type="button" onClick={() => setSettingsFor(briefLead.id)}>Lead settings</button>
            {briefReadiness.kind !== "paused" && <button className="ghost" type="button" onClick={() => { setSettingsTab("models"); setPane("settings"); setRail(false); sheetRef.current?.focus({ preventScroll: true }); }}>Model providers</button>}
          </div>}
          <div className="composer-box">
            <textarea value={draft} rows={1} placeholder={briefReadiness.ready ? `Brief ${briefLead.name} for ${channel.name}` : `Draft a brief for ${channel.name}`}
              aria-label={`Brief ${briefLead.name}`} aria-describedby={briefReadiness.ready ? undefined : "brief-readiness-hint"}
              onChange={e => { setDraft(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${Math.min(e.target.scrollHeight, 168)}px`; }}
              onKeyDown={submitComposerOnEnter} />
            <ComposerAction key={composerActionKey} running={!!activeTurn} disabled={!draft.trim() || busy || !briefReadiness.ready}
              sendLabel="Brief the organisation" stopLabel="Stop the brief" stopTitle="Stop the brief; every post that has already landed is kept" onStop={stop} />
          </div>
          <div className="composer-bar">
            <span className="fact">{briefReadiness.ready ? <><b>{briefReadiness.profile.label}</b><s>{briefReadiness.profile.model}</s></> : <>draft only · brief unavailable</>}</span>
            {briefReadiness.ready && <span className="composer-note"><Users size={12} />{leadCeiling === 0 ? `${briefLead.name} answers alone` : `up to ${leadCeiling} teammate posts land here`}</span>}
            <span className="push mono">{draft.trim() ? <>{est(draft)} est. tokens</> : activeTurn ? <>one turn · posts land as they finish</> : <span className="only-wide">Enter sends · Shift+Enter newline</span>}</span>
          </div>
        </form> : <div className="composer" style={hueOf(briefLead.id)}><div className="composer-files"><span className="composer-file-hint" role="status">{composerBlockedReason}</span></div></div>}
      </>}
    </main>

    <aside className={`board ${activity ? "open" : ""}`}>
      <div className="board-head">
        <strong>Activity</strong>
        <span className="push" />
        <button type="button" className="icon-btn" aria-label="Refresh activity" title="Check the latest stored activity" onClick={() => { void load(); }}><RotateCcw size={15} /></button>
        <button className="icon-btn only-narrow" onClick={() => setActivity(false)} aria-label="Close activity"><X size={15} /></button>
      </div>
      <div className="board-body">
        {inFlight.length > 0 && <div className="board-sec">
          <div className="group-label"><Zap size={11} /><span>In flight</span></div>
          {inFlight.map((row, i) => <div className="bd-row live" key={i} style={hue}>
            <span className="st"><i className="caret-st" /></span>
            <span className="bd-main"><b>{row.label}</b>{row.note && <em>{row.note}</em>}</span>
          </div>)}
        </div>}

        {(realPending.length > 0 || waitingRows.length > 0 || dueRoutines.length > 0) && <div className="board-sec">
          <div className="group-label"><ShieldCheck size={11} /><span>Needs attention</span><span className="group-count">{realPending.length + waitingRows.length + dueRoutines.length}</span></div>
          {realPending.map(a => <div className="bd-row" key={a.id}>
            <span className={`st ${toneOf(a.status)}`}><i /></span>
            <span className="bd-main"><b>{a.title}</b><em>{a.detail}</em>
              <span className="bd-actions"><button disabled={writeBlocked} className="ghost" aria-disabled={busy} data-approval-id={a.id} data-approval-destination={`approval-record-a${a.id}`} data-approval-fallback="approval-record-heading" onClick={() => { if (!busy) void act("decideApproval", { approvalId: a.id, decision: "REJECTED" }, "Rejected"); }}>Reject</button><button disabled={writeBlocked} className="primary" aria-disabled={busy} data-approval-id={a.id} data-approval-destination={`approval-record-a${a.id}`} data-approval-fallback="approval-record-heading" onClick={() => { if (!busy) void act("decideApproval", { approvalId: a.id, decision: "APPROVED" }, "Recorded. Nothing was sent."); }}>Approve</button></span>
            </span>
            <time className="mono">{stamp(a.createdAt)}</time>
          </div>)}
          {waitingRows.map(w => <button className="bd-row" key={w.run.id} onClick={() => { openSeat(w.run.agentId); setDialog(w.run); }}>
            <span className={`st ${w.tone}`}><i /></span>
            <span className="bd-main"><b>{w.run.title}</b><em>{byId(w.run.agentId)?.name ?? "removed seat"} · {w.note}</em></span>
            <time className="mono">{stamp(w.run.startedAt)}</time>
          </button>)}
          {dueRoutines.map(r => <button className="bd-row" key={r.id} onClick={() => openSeat(r.agentId)}>
            <span className="st waiting"><i /></span>
            <span className="bd-main"><b>{r.name} is due</b><em>{describeSchedule(r.schedule, r.timezone)} · executes as this workspace is read</em></span>
            <time className="mono">{stamp(r.nextRunAt!)}</time>
          </button>)}
        </div>}

        <div className="board-sec">
          <div className="group-label"><CalendarDays size={11} /><span>Upcoming</span><span className="group-count">{upcoming.length}</span></div>
          {!upcoming.length && <p className="board-none">No enabled routine is waiting for its next time.</p>}
          {upcoming.map(r => <button className="bd-row" key={r.id} onClick={() => openSeat(r.agentId)}>
            <span className="st"><i /></span>
            <span className="bd-main"><b>{r.name}</b><em>{byId(r.agentId)?.name ?? "removed seat"} · {describeSchedule(r.schedule, r.timezone)}</em></span>
            <span className="bd-side"><time className="mono">{stamp(r.nextRunAt!)} · in {agoTo(r.nextRunAt!, nowMs)}</time></span>
          </button>)}
        </div>

        <div className="board-sec">
          <div className="group-label" id="approval-record-heading" tabIndex={-1}><Activity size={11} /><span>Record</span><span className="group-count">{recordRows.length}</span></div>
          {!recordRows.length && <div className="blank"><h3>Nothing recorded yet</h3><p>Send a reply, schedule a routine, build a team. This board prints what the server stored, nothing else.</p></div>}
          {recordRows.slice(0, 24).map(row => row.open ? <button className="bd-row" key={row.id} onClick={row.open}>
            <span className={`st ${row.tone}`}><i /></span>
            <span className="bd-main"><b>{row.label}</b><em>{row.note}</em></span>
            <span className="bd-side">{row.sample ? <span className="chip idle"><i />sample</span> : row.state ? <State status={row.state} /> : null}<time className="mono">{stamp(row.time)}</time></span>
          </button> : <div className="bd-row" key={row.id} id={row.id.startsWith("a") ? `approval-record-${row.id}` : undefined} tabIndex={row.id.startsWith("a") ? -1 : undefined}>
            <span className={`st ${row.tone}`}><i /></span>
            <span className="bd-main"><b>{row.label}</b><em>{row.note}</em></span>
            <span className="bd-side">{row.sample ? <span className="chip idle"><i />sample</span> : row.state ? <State status={row.state} /> : null}<time className="mono">{stamp(row.time)}</time></span>
          </div>)}
        </div>
      </div>
      <div className="board-foot">
        <span className={`board-sched ${data.scheduler.headline}`}><i />{data.scheduler.headline === "always-on" ? "Scheduler live · fires on time" : data.scheduler.headline === "degraded" ? "Scheduler went silent" : "Scheduler runs on open"}</span>
        <span className="board-usage mono">{callsToday} of {data.limits.dailyModelCalls || "no"} model calls today</span>
      </div>
    </aside>

    {activity && <div className="scrim-rail only-narrow" onClick={() => setActivity(false)} />}

    {dialog === "agent" && <AccessibleDialog labelledBy="create-agent-title" onDismiss={() => setDialog(null)}>
      <form aria-busy={busy || undefined} onSubmit={async e => {
        e.preventDefault();
        if (busy) return;
        const r = await act("createAgent", agentForm, `${agentForm.name || "Your agent"} is ready`);
        if (r) {
          createdAgentFocus.current = r.agentId;
          setDialog(null);
          openSeat(r.agentId);
          setAgentForm({ name: "", role: "", instructions: "", provider: "auto" });
        }
      }}>
        <div className="dialog-top"><span className="mark"><Sparkles size={14} /></span><h2 id="create-agent-title">New agent</h2><button type="button" className="icon-btn x" onClick={() => setDialog(null)} aria-label="Close"><X size={15} /></button></div>
        <div className="field"><label htmlFor="an">Name</label><input disabled={writeBlocked} id="an" required data-dialog-initial-focus maxLength={40} placeholder="Nova" value={agentForm.name} onChange={e => setAgentForm({ ...agentForm, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="ar">What do they do?</label><input disabled={writeBlocked} id="ar" required maxLength={80} placeholder="Research analyst" value={agentForm.role} onChange={e => setAgentForm({ ...agentForm, role: e.target.value })} /></div>
        <div className="field"><label htmlFor="ai">Instructions</label><textarea disabled={writeBlocked} id="ai" rows={4} placeholder="How should they help?" value={agentForm.instructions} onChange={e => setAgentForm({ ...agentForm, instructions: e.target.value })} /></div>
        <div className="field"><label htmlFor="ap">Chat model</label><select disabled={writeBlocked} id="ap" value={agentForm.provider} onChange={e => setAgentForm({ ...agentForm, provider: e.target.value })}><option value="auto">Auto · first configured model</option>{data.profiles.map(p => <option key={p.name} value={p.name}>{p.label}{p.configured ? "" : " · no key"}</option>)}<option value="local">Local · no model</option></select></div>
        <div className="dialog-actions"><button type="button" className="ghost" onClick={() => setDialog(null)}>Cancel</button><button className="primary" type="submit" disabled={writeBlocked || busy}>Create agent</button></div>
      </form>
    </AccessibleDialog>}

    {dialog === "routine" && <AccessibleDialog labelledBy="create-routine-title" onDismiss={dismissRoutine}>
      <form aria-busy={busy || undefined} onSubmit={async e => {
        e.preventDefault();
        if (busy) return;
        const ticket = ++routineSaveTicket.current;
        setRoutineSaveFailed(false);
        const r = await act("createRoutine", routineForm, "Routine saved");
        if (ticket !== routineSaveTicket.current) return;
        if (r) dismissRoutine();
        else setRoutineSaveFailed(true);
      }}>
        <div className="dialog-top"><span className="mark" ><CalendarDays size={14} /></span><h2 id="create-routine-title">New routine</h2><button type="button" className="icon-btn x" onClick={dismissRoutine} aria-label="Close"><X size={15} /></button></div>
        <div className="field"><label htmlFor="rn">Name</label><input disabled={writeBlocked} id="rn" required data-dialog-initial-focus placeholder="Morning briefing" value={routineForm.name} onChange={e => setRoutineForm({ ...routineForm, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="ra">Agent</label><select disabled={writeBlocked} id="ra" value={routineForm.agentId} onChange={e => setRoutineForm({ ...routineForm, agentId: e.target.value })}>{data.agents.map(a => <option key={a.id} value={a.id}>{a.name} — {a.role}</option>)}</select></div>
        <div className="field"><label htmlFor="rd">What should they do?</label><textarea disabled={writeBlocked} id="rd" required rows={3} value={routineForm.description} onChange={e => setRoutineForm({ ...routineForm, description: e.target.value })} /></div>
        <div className="field"><label>Schedule</label><ScheduleBuilder value={routineForm.schedule} timezone={data.workspace.timezone} onChange={schedule => setRoutineForm({ ...routineForm, schedule })} />
          <RoutinePreflight seat={data.agents.find(a => a.id === routineForm.agentId)} profiles={data.profiles} usage={data.limits.usage} dailyModelCalls={data.limits.dailyModelCalls} scheduler={data.scheduler.headline} /></div>
        {routineSaveFailed && <p className="hint" role="alert">The routine was not saved. Your entries are still here; try again.</p>}
        <div className="dialog-actions"><button type="button" className="ghost" onClick={dismissRoutine}>Cancel</button><button className="primary" type="submit" disabled={writeBlocked || busy}>Save routine</button></div>
      </form>
    </AccessibleDialog>}

    {dialog === "research" && <AccessibleDialog labelledBy="create-research-title" onDismiss={dismissResearch}>
      <form aria-busy={busy || undefined} onSubmit={async e => {
        e.preventDefault();
        if (busy || !researchForm.name.trim()) return;
        const ticket = ++researchSaveTicket.current;
        setResearchSaveFailed(false);
        const r = await act("createResearchProject", { name: researchForm.name, question: researchForm.question, ...(researchForm.agentId ? { agentId: researchForm.agentId } : {}), ...(researchForm.teamId ? { teamId: researchForm.teamId } : {}) }, "Research project created");
        if (ticket !== researchSaveTicket.current) return;
        if (r) { dismissResearch(); setResearchId(String((r as { projectId?: string }).projectId ?? "")); setPane("research"); setResearchForm({ name: "", question: "", agentId: "", teamId: "" }); }
        else setResearchSaveFailed(true);
      }}>
        <div className="dialog-top"><span className="mark"><BookOpen size={14} /></span><h2 id="create-research-title">New research project</h2><button type="button" className="icon-btn x" onClick={dismissResearch} aria-label="Close"><X size={15} /></button></div>
        <div className="field"><label htmlFor="rs-name">Name</label><input disabled={writeBlocked} id="rs-name" required data-dialog-initial-focus maxLength={80} placeholder="Q4 pricing" value={researchForm.name} onChange={e => setResearchForm({ ...researchForm, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="rs-q">Question</label><textarea disabled={writeBlocked} id="rs-q" rows={3} maxLength={1000} placeholder="What do competitors charge per seat, and what is included?" value={researchForm.question} onChange={e => setResearchForm({ ...researchForm, question: e.target.value })} /></div>
        <div className="field"><label htmlFor="rs-agent">Seat (optional)</label><select disabled={writeBlocked} id="rs-agent" value={researchForm.agentId} onChange={e => setResearchForm({ ...researchForm, agentId: e.target.value })}><option value="">Unassigned</option>{data.agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>
        <div className="field"><label htmlFor="rs-team">Organisation (optional)</label><select disabled={writeBlocked} id="rs-team" value={researchForm.teamId} onChange={e => setResearchForm({ ...researchForm, teamId: e.target.value })}><option value="">None</option>{data.teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
        {researchSaveFailed && <p className="hint" role="alert">Could not confirm creation. Your entries are still here; check the project list before trying again.</p>}
        <div className="dialog-actions"><button type="button" className="ghost" onClick={dismissResearch}>Cancel</button><button className="primary" type="submit" disabled={writeBlocked || (busy || !researchForm.name.trim())}>Create project</button></div>
      </form>
    </AccessibleDialog>}

    {dialog === "team" && <AccessibleDialog labelledBy="create-team-title" onDismiss={dismissTeam}><form aria-busy={busy || undefined} onSubmit={async e => { e.preventDefault(); if (busy || writeBlocked) return; const ticket = ++teamSaveTicket.current; const r = await act("createEmptyTeam", teamForm, `${teamForm.name} created`); if (teamSaveTicket.current !== ticket) return; if (!r) { setTeamSaveFailed(true); return; } dismissTeam(); setOrgTab("teams"); setOrgSel(String((r as { teamId?: string }).teamId ?? "")); setPane("org"); setTeamForm({ name: "", brief: "" }); }}>
        <div className="dialog-top"><span className="mark"><Network size={14} /></span><h2 id="create-team-title">New team</h2><button type="button" className="icon-btn x" onClick={dismissTeam} aria-label="Close"><X size={15} /></button></div>
        <div className="field"><label htmlFor="tn">Team name</label><input disabled={writeBlocked} id="tn" data-dialog-initial-focus required maxLength={60} placeholder="Growth" value={teamForm.name} onChange={e => setTeamForm({ ...teamForm, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="tb">What is it for?</label><textarea disabled={writeBlocked} id="tb" rows={3} maxLength={400} placeholder="Shared goal, scope, or how the team should work." value={teamForm.brief} onChange={e => setTeamForm({ ...teamForm, brief: e.target.value })} /></div>
        {teamSaveFailed && <p className="hint" role="alert">Could not confirm creation. Your entries are still here; check the team list before trying again.</p>}
        <div className="dialog-actions"><button type="button" className="ghost" onClick={dismissTeam}>Cancel</button><button className="primary" disabled={writeBlocked || busy}>Create team</button></div>
      </form></AccessibleDialog>}

    {dialog && typeof dialog === "object" && <AccessibleDialog key={dialog.id} wide labelledBy="run-detail-title" onDismiss={() => setDialog(null)}>
        <div className="dialog-top"><span className="mark"><Activity size={14} /></span><h2 id="run-detail-title">{dialog.title}</h2><button type="button" data-dialog-initial-focus className="icon-btn x" onClick={() => setDialog(null)} aria-label="Close"><X size={15} /></button></div>
        <div className="dialog-meta"><State status={dialog.status} sample={isSample(dialog)} /><span className="mono">{dayLabel(dialog.startedAt)} {clock(dialog.startedAt)}</span><span>{byId(dialog.agentId)?.name ?? "removed agent"}</span><span title="A run pins the instructions and capabilities it started with; a later edit cannot rewrite it.">{dialog.agentVersionId ? "instructions pinned" : "instructions were not pinned for this run"}</span></div>
        <p className="dialog-summary">{dialog.summary}</p>
        {data.runs.some(r => r.id === dialog.id && r.status === "RUNNING" && r.queueOwnership === "lease-recorded") && <p className="hint">The linked queue attempt has a current recorded lease. This is not proof of progress or delivery.</p>}
        {data.runs.some(r => r.id === dialog.id && r.status === "RUNNING" && r.queueOwnership === "unconfirmed") && <p className="hint">The original queue attempt has no matching current lease. Its outcome is uncertain; inspect the recorded steps before taking action.</p>}
        {data.runs.some(r => r.id === dialog.id && r.longRunning) && <p className="hint">This run has been recorded as running for at least 15 minutes. Its age does not confirm progress, failure, or external effects. Inspect recorded steps and queue activity before deciding whether to stop it; never replay solely because it is old.</p>}
        <div className="rows">{data.steps.filter(s => s.runId === dialog.id).map(s => <div className="row" key={s.id}><span className="row-face"><Check size={14} /></span><span className="row-main"><strong>{s.title}</strong><span>{s.detail}</span></span><span className="row-side"><time className="mono">{clock(s.createdAt)}</time></span></div>)}{!data.steps.some(s => s.runId === dialog.id) && <div className="row"><span className="row-main"><span>No steps recorded.</span></span></div>}</div>
        {data.steps.some(s => s.runId === dialog.id) && <div className="dialog-actions"><button className="ghost" disabled={writeBlocked || busy} onClick={async () => { const visit = dialogVisit.current; if (await act("draftSkillFromRun", { runId: dialog.id }, "Skill drafted from this run — review it in Integrations › Skills") && dialogVisit.current === visit) setDialog(null); }}><BookOpen size={14} />Draft skill from this run</button></div>}
        {["FAILED", "TIMED_OUT"].includes(dialog.status) && <div className="dialog-actions" style={{ width: "100%", flexDirection: "column", alignItems: "stretch" }}>
          <div className="field"><label htmlFor="promote-expected">Promote this failure into the suite — the answer must never contain</label><input disabled={writeBlocked} id="promote-expected" maxLength={500} placeholder="the fragment that would prove this was wrong" value={promoteExpected} onChange={e => setPromoteExpected(e.target.value)} /></div>
          <button className="ghost" disabled={writeBlocked || (busy || promoteExpected.trim().length < 2)} onClick={async () => { const visit = dialogVisit.current; if (await act("promoteRunToEval", { runId: dialog.id, expected: promoteExpected.trim() }, "Promoted — it is in this seat's eval tasks now") && dialogVisit.current === visit) { setPromoteExpected(""); setDialog(null); setPane("scheduler"); setAutoTab("evals"); } }}><Gauge size={14} />Promote to eval task</button>
        </div>}
        {dialog.status === "RUNNING" && <>
          <p className="hint">Recording a stop cannot undo work already admitted. Check the recorded steps and token usage; missing evidence does not prove nothing happened.</p>
          <div className="dialog-actions"><button className="ghost" disabled={writeBlocked || busy} onClick={async () => { const visit = dialogVisit.current; if (await act("cancelRun", { runId: dialog.id }, "Stop recorded") && dialogVisit.current === visit) setDialog(null); }}>Record stop</button></div>
        </>}
    </AccessibleDialog>}

    {settingsFor && byId(settingsFor) && <AgentDialog key={settingsFor} agent={byId(settingsFor)!} team={(() => { const id = byId(settingsFor)?.teamId; return id ? data.teams.find(t => t.id === id) ?? null : null; })()} tierActive={!!data.workspace.creatorAgentId} profiles={data.profiles} teammates={(() => { const target = byId(settingsFor); if (!target?.teamId) return []; return data.agents.filter(a => a.teamId === target.teamId && a.id !== target.id).map(a => ({ id: a.id, name: a.name, role: a.role })); })()} busy={busy} act={act} toolNotes={data.toolNotes} inbox={data.inboxes.find(i => i.agentId === settingsFor) ?? null} origin={origin} notify={setToast} onClose={() => setSettingsFor(null)} onAskDelete={setAskDelete} />}

    {askDelete && deletePlan && <AccessibleDialog role="alertdialog" labelledBy="delete-dialog-title" describedBy="delete-dialog-description"
      onDismiss={() => setAskDelete(null)} style={{ width: 'min(380px, 100%)' }}>
        <div className="dialog-top"><span className="mark" style={{ background: 'var(--fault)' }}><Trash2 size={14} /></span><h2 id="delete-dialog-title">{deletePlan.heading}</h2><button type="button" className="icon-btn x" onClick={() => setAskDelete(null)} aria-label="Close"><X size={15} /></button></div>
        <p id="delete-dialog-description" className="dialog-summary" style={{ marginBottom: 0 }}>{deletePlan.description}</p>
        <div className="dialog-actions">
          <button type="button" className="ghost" data-dialog-initial-focus onClick={() => setAskDelete(null)}>Keep it</button>
          <button type="button" className="primary solid-fault" disabled={writeBlocked || busy} onClick={async () => {
            const target = askDelete;
            setAskDelete(null);
            const result = await act(deletePlan.action, deletePlan.payload, deletePlan.success);
            if (result && target.kind === "agent") {
              setSettingsFor(null);
              if (agentId === target.id) setAgentId(null);
            }
          }}>{deletePlan.button}</button>
        </div>
    </AccessibleDialog>}

    {toast && <div className="toast"><CircleHelp size={16} style={{ color: "var(--ink-2)" }} /><span>{toast}</span><button className="x" onClick={() => setToast(null)} aria-label="Dismiss"><X size={15} /></button></div>}
  </div></ApprovalFocusBoundary></ReadOnlyWorkspace.Provider>;
}

/** The team's chart, drawn from stored `manager_id` rows: every node is a seat you can open,
 * indented by reporting depth, dotted by what the seat's stored rows say it is doing. */
function SeatBranch({ node, depth, members, current, toneOfSeat, counts, lastAt, visible, onOpen }: {
  node: OrgNode; depth: number; members: Agent[]; current?: string; toneOfSeat: (id: string) => Tone;
  counts: (id: string) => number; lastAt: (id: string) => Message | undefined; visible: (a: Agent) => boolean; onOpen: (id: string) => void;
}) {
  const agent = members.find(a => a.name === node.name);
  return <>
    {agent && visible(agent) && <SeatNode
      selected={current === agent.id}
      agent={agent}
      secondary={depth === 0 ? (node.descendants > 0 ? `${node.descendants} seats below this one` : agent.role) : agent.role}
      dot={toneOfSeat(agent.id)}
      count={counts(agent.id)}
      lastAt={lastAt(agent.id)?.createdAt}
      indent={depth}
      onSelect={() => onOpen(agent.id)}
    />}
    {node.children.map(c => <SeatBranch key={c.name} node={c} depth={depth + 1} members={members} current={current} toneOfSeat={toneOfSeat} counts={counts} lastAt={lastAt} visible={visible} onOpen={onOpen} />)}
  </>;
}

/**
 * The research surface. It is deliberately model-free: a source is fetched through the same policy
 * as the model's web tool or pasted with its excerpt, and a finding may cite only sources in its own
 * project. The brief is assembled locally so it can be copied even when no provider is configured.
 */
function ResearchPane({ projects, sources, findings, agents, teams, projectId, onSelect, busy, act, notify, onAskDelete, onNew }: {
  projects: ResearchProject[]; sources: ResearchSource[]; findings: ResearchFinding[];
  agents: Agent[]; teams: Team[]; projectId: string | null; onSelect: (id: string) => void;
  busy: boolean; act: (a: string, p?: Record<string, unknown>, s?: string) => Promise<unknown>;
  notify: (message: string) => void; onAskDelete: (id: string, name: string) => void; onNew: () => void;
}) {
  const writeBlocked = useContext(ReadOnlyWorkspace);
  const project = projects.find(p => p.id === projectId) ?? projects[0] ?? null;
  const [editing, setEditing] = useState(false);
  const [edit, setEdit] = useState(() => ({ name: project?.name ?? "", question: project?.question ?? "", agentId: project?.agentId ?? "", teamId: project?.teamId ?? "" }));
  const [mode, setMode] = useState<"fetch" | "paste">("fetch");
  const [src, setSrc] = useState({ url: "", text: "", title: "", note: "", tag: "" });
  const [finding, setFinding] = useState({ text: "", sourceIds: [] as string[] });

  if (!project) return <div className="pane">
    <div className="pane-head"><div><p>A project is a question, the sources behind it, and the findings that cite them.</p></div><div className="push" /><button disabled={writeBlocked} className="primary" onClick={onNew}><Plus size={15} />New project</button></div>
    <div className="blank"><h3>No research yet</h3><p>Start with a question. Sources can be fetched or pasted, and the brief stays copyable without a model.</p><button disabled={writeBlocked} className="primary" onClick={onNew}><Plus size={14} />Create a project</button></div>
  </div>;

  const ordered = sources.filter(s => s.projectId === project.id).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt));
  const numbers = new Map(ordered.map((source, index) => [source.id, index + 1]));
  const findingsFor = findings.filter(f => f.projectId === project.id);
  const archived = project.status === "ARCHIVED";
  const copyBrief = async () => {
    try {
      await navigator.clipboard.writeText(researchBrief(project, ordered, findingsFor));
      notify("Brief copied — question, findings and numbered sources.");
    } catch { notify("The browser refused the clipboard. Select the source text instead."); }
  };
  const saveEdit = async () => {
    const r = await act("updateResearchProject", { projectId: project.id, name: edit.name, question: edit.question, agentId: edit.agentId || null, teamId: edit.teamId || null }, "Project saved");
    if (r) setEditing(false);
  };
  const addSource = async () => {
    const payload = mode === "fetch"
      ? { projectId: project.id, url: src.url, note: src.note, tag: src.tag }
      : { projectId: project.id, ...(src.url.trim() ? { url: src.url } : {}), text: src.text, title: src.title, note: src.note, tag: src.tag };
    const r = await act("addResearchSource", payload, mode === "fetch" ? "Source fetched and saved" : "Excerpt saved");
    if (r) setSrc({ url: "", text: "", title: "", note: "", tag: "" });
  };
  const saveFinding = async () => {
    const r = await act("saveResearchFinding", { projectId: project.id, text: finding.text, sourceIds: finding.sourceIds }, "Finding saved with its sources");
    if (r) setFinding({ text: "", sourceIds: [] });
  };

  return <div className="pane">
    <div className="pane-head">
      <div><h1>{project.name}</h1><p>{project.question || "No question recorded yet — add one so the brief says what this answers."}</p></div>
      <div className="push" />
      <button className="ghost" onClick={copyBrief}><Copy size={14} />Copy brief</button>
      <button disabled={writeBlocked} className="ghost" onClick={() => setEditing(v => !v)}><Pencil size={14} />{editing ? "Close" : "Edit"}</button>
      <button disabled={writeBlocked} className="ghost" onClick={async () => { await act("updateResearchProject", { projectId: project.id, status: archived ? "ACTIVE" : "ARCHIVED" }, archived ? "Project reopened" : "Project archived"); }}><ShieldCheck size={14} />{archived ? "Reopen" : "Archive"}</button>
      <button disabled={writeBlocked} className="icon-btn" title="Delete this project" onClick={() => onAskDelete(project.id, project.name)}><Trash2 size={15} /></button>
    </div>
    <div className="facts research-facts">
      <span className={`fact ${archived ? "" : "live"}`}><i className="fact-dot" />{archived ? "archived" : "active"}</span>
      <span className="fact">{ordered.length} source{ordered.length === 1 ? "" : "s"}</span>
      <span className="fact">{findingsFor.length} finding{findingsFor.length === 1 ? "" : "s"}</span>
      {project.agentId && <span className="fact">{agents.find(a => a.id === project.agentId)?.name ?? "assigned seat"}</span>}
      {project.teamId && <span className="fact">{teams.find(t => t.id === project.teamId)?.name ?? "organisation"}</span>}
    </div>

    {editing && <div className="stack"><div className="block">
      <div className="field"><label htmlFor="rp-name">Name</label><input disabled={writeBlocked} id="rp-name" maxLength={80} value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} /></div>
      <div className="field"><label htmlFor="rp-q">Question</label><textarea disabled={writeBlocked} id="rp-q" rows={3} maxLength={1000} value={edit.question} onChange={e => setEdit({ ...edit, question: e.target.value })} /></div>
      <div className="field"><label htmlFor="rp-agent">Seat</label><select disabled={writeBlocked} id="rp-agent" value={edit.agentId} onChange={e => setEdit({ ...edit, agentId: e.target.value })}><option value="">Unassigned</option>{agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>
      <div className="field"><label htmlFor="rp-team">Organisation</label><select disabled={writeBlocked} id="rp-team" value={edit.teamId} onChange={e => setEdit({ ...edit, teamId: e.target.value })}><option value="">None</option>{teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
      <button className="primary" disabled={writeBlocked || (busy || !edit.name.trim())} onClick={saveEdit}>Save project</button>
    </div></div>}

    <h2 className="pane-h2">Add a source<span className="mono">{mode === "fetch" ? "https only · same policy as web_fetch" : "pasted excerpt · no network call"}</span></h2>
    <div className="stack"><div className="block">
      <div className="seg" role="group" aria-label="Source mode">
        <button disabled={writeBlocked} type="button" className={mode === "fetch" ? "on" : ""} onClick={() => setMode("fetch")}>Fetch a URL</button>
        <button disabled={writeBlocked} type="button" className={mode === "paste" ? "on" : ""} onClick={() => setMode("paste")}>Paste an excerpt</button>
      </div>
      {mode === "fetch" ? <>
        <div className="field"><label htmlFor="src-url">URL</label><input disabled={writeBlocked} id="src-url" maxLength={2000} placeholder="https://example.com/report" value={src.url} onChange={e => setSrc({ ...src, url: e.target.value })} /><span className="hint">Public https only, no credentials, no ports, three redirects. The readable excerpt is stored with the final URL.</span></div>
        <div className="field"><label htmlFor="src-note">Why it matters (optional)</label><input disabled={writeBlocked} id="src-note" maxLength={600} placeholder="Supports the per-seat pricing claim" value={src.note} onChange={e => setSrc({ ...src, note: e.target.value })} /></div>
        <div className="field"><label htmlFor="src-tag">Tag (optional)</label><input disabled={writeBlocked} id="src-tag" maxLength={40} placeholder="pricing" value={src.tag} onChange={e => setSrc({ ...src, tag: e.target.value })} /></div>
        <button className="primary" disabled={writeBlocked || (busy || !src.url.trim())} onClick={addSource}>Fetch and save</button>
      </> : <>
        <div className="field"><label htmlFor="src-text">Excerpt</label><textarea disabled={writeBlocked} id="src-text" rows={5} maxLength={20000} placeholder="Paste the passage you are relying on." value={src.text} onChange={e => setSrc({ ...src, text: e.target.value })} /></div>
        <div className="field"><label htmlFor="src-title">Title</label><input disabled={writeBlocked} id="src-title" maxLength={300} placeholder="Interview notes, 12 March" value={src.title} onChange={e => setSrc({ ...src, title: e.target.value })} /></div>
        <div className="field"><label htmlFor="src-purl">Source URL (optional)</label><input disabled={writeBlocked} id="src-purl" maxLength={2000} placeholder="https://…" value={src.url} onChange={e => setSrc({ ...src, url: e.target.value })} /></div>
        <div className="field"><label htmlFor="src-pnote">Why it matters (optional)</label><input disabled={writeBlocked} id="src-pnote" maxLength={600} value={src.note} onChange={e => setSrc({ ...src, note: e.target.value })} /></div>
        <button className="primary" disabled={writeBlocked || (busy || src.text.trim().length < 10)} onClick={addSource}>Save excerpt</button>
      </>}
    </div></div>

    <h2 className="pane-h2">Sources<span className="mono">{ordered.length} · numbered the same way in the brief</span></h2>
    {ordered.length ? <div className="rows">{ordered.map(source => <div className="row" key={source.id}>
      <span className="row-face mono">[{numbers.get(source.id)}]</span>
      <span className="row-main">
        <strong>{source.url ? <a href={source.url} target="_blank" rel="noreferrer">{source.title || source.host || source.url}</a> : source.title || "Pasted note"} {source.pinned && <Pin size={11} />}</strong>
        <span>{source.host || "pasted"} · {source.tag ? `${source.tag} · ` : ""}{source.fetchedAt ? `fetched ${stamp(source.fetchedAt)}` : `saved ${stamp(source.createdAt)}`}</span>
        {source.note && <span className="row-when">{source.note}</span>}
        <details className="research-excerpt"><summary>Excerpt</summary><p>{source.excerpt || "No excerpt stored."}</p></details>
      </span>
      <span className="row-actions">
        <button className="icon-btn" title={source.pinned ? "Unpin" : "Pin to the top of the brief"} disabled={writeBlocked || busy} onClick={() => void act("updateResearchSource", { sourceId: source.id, pinned: !source.pinned }, source.pinned ? "Unpinned" : "Pinned")}>{source.pinned ? <PinOff size={14} /> : <Pin size={14} />}</button>
        {source.url && <a className="icon-btn" href={source.url} target="_blank" rel="noreferrer" title="Open the source"><ExternalLink size={14} /></a>}
        <button className="icon-btn" title="Remove this source" disabled={writeBlocked || busy} onClick={() => { if (window.confirm("Remove this source? The findings that cited it keep their text.")) void act("deleteResearchSource", { sourceId: source.id }, "Source removed"); }}><Trash2 size={14} /></button>
      </span>
    </div>)}</div> : <div className="blank"><h3>No sources yet</h3><p>Fetch a public page or paste an excerpt. Nothing is invented to fill the gap.</p></div>}

    <h2 className="pane-h2">Findings<span className="mono">{findingsFor.length} · cite sources by number</span></h2>
    <div className="stack"><div className="block">
      <div className="field"><label htmlFor="fd-text">What did you establish?</label><textarea disabled={writeBlocked} id="fd-text" rows={3} maxLength={2000} placeholder="Every rival charges per seat; only one includes audit history." value={finding.text} onChange={e => setFinding({ ...finding, text: e.target.value })} /></div>
      <div className="field"><label>Sources behind it</label>{ordered.length ? ordered.map(source => <label key={source.id} className="check-row"><input disabled={writeBlocked} type="checkbox" checked={finding.sourceIds.includes(source.id)} onChange={e => setFinding({ ...finding, sourceIds: e.target.checked ? [...finding.sourceIds, source.id] : finding.sourceIds.filter(id => id !== source.id) })} /><span>[{numbers.get(source.id)}] {source.title || source.host || "Pasted note"}</span></label>) : <span className="hint">Add a source first; a finding may cite only sources in this project.</span>}</div>
      <button className="primary" disabled={writeBlocked || (busy || finding.text.trim().length < 3)} onClick={saveFinding}>Save finding</button>
    </div></div>
    {findingsFor.length ? <div className="rows">{findingsFor.map(item => <div className="row" key={item.id}>
      <span className="row-face"><Brain size={14} /></span>
      <span className="row-main"><strong>{item.text}</strong><span>{item.sourceIds.length ? `cites ${item.sourceIds.map(id => numbers.has(id) ? `[${numbers.get(id)}]` : "[removed]").join(" ")}` : "no source cited"} · {stamp(item.createdAt)}</span></span>
      <span className="row-actions"><button className="icon-btn" title="Delete finding" disabled={writeBlocked || busy} onClick={() => { if (window.confirm("Delete this finding? Sources stay.")) void act("deleteResearchFinding", { findingId: item.id }, "Finding removed"); }}><Trash2 size={14} /></button></span>
    </div>)}</div> : <div className="blank"><h3>No findings yet</h3><p>A finding is a sentence you can defend, with the sources that support it.</p></div>}
  </div>;
}

function CapabilitiesEditor({ caps, setCaps, teammates, toolNotes }: { caps: Capabilities; setCaps: (c: Capabilities) => void; teammates: { id: string; name: string; role: string }[]; toolNotes: Record<string, string> }) {
  const writeBlocked = useContext(ReadOnlyWorkspace);
  const effective = new Set(resolveTools(caps as unknown as ToolCaps, { hasTeam: teammates.length > 0 }));
  const toggleTool = (id: string) => setCaps({ ...caps, tools: caps.tools.includes(id) ? caps.tools.filter(t => t !== id) : [...caps.tools, id] });
  const toggleSkill = (id: string) => setCaps({ ...caps, skills: caps.skills.includes(id) ? caps.skills.filter(x => x !== id) : [...caps.skills, id] });
  const setList = (key: "canConsult" | "canHandoffTo", next: boolean, id: string) => {
    const current = caps[key].includes("*") ? teammates.map(t => t.id) : caps[key];
    const value = next ? Array.from(new Set([...current, id])) : current.filter(v => v !== id);
    setCaps({ ...caps, [key]: value });
  };
  const everyone = (key: "canConsult" | "canHandoffTo", on: boolean) => setCaps({ ...caps, [key]: on ? teammates.map(t => t.id) : [] });
  return <div className="caps">
    <div className="caps-group">
      <label className="caps-label">Tools</label>
      <p className="caps-help">Only what this deployment can actually perform is selectable. Everything else is listed so you can see the boundary, not pretend it away.</p>
      {TOOL_REGISTRY.map(t => {
        const granted = caps.tools.includes(t.id);
        const dormant = t.available && granted && !effective.has(t.id);
        return <label key={t.id} className={`tool-row ${t.available ? "" : "off"} ${dormant ? "dormant" : ""}`} title={t.available ? t.description : (toolNotes[t.id] ?? t.whyUnavailable)}>
          <input type="checkbox" disabled={writeBlocked || (!t.available)} checked={granted} onChange={() => toggleTool(t.id)} />
          <span className="tool-row-main"><b>{t.label}</b><em>{t.available ? (dormant ? `${t.description} — inactive until this agent joins a team.` : t.description) : (toolNotes[t.id] ?? t.whyUnavailable)}</em></span>
          <span className={`chip ${dormant ? "waiting" : t.available ? "ran" : "idle"}`}><i />{dormant ? "no team" : t.available ? t.kind : "unavailable"}</span>
        </label>;
      })}
    </div>
    <div className="caps-group">
      <label className="caps-label">Permission mode</label>
      <div className="seg" role="group" aria-label="Permission mode">
        {(["default", "plan", "auto"] as const).map(m => <button disabled={writeBlocked} type="button" key={m} className={caps.permissionMode === m ? "on" : ""} onClick={() => setCaps({ ...caps, permissionMode: m })}>{m}</button>)}
      </div>
      <p className="caps-help">{caps.permissionMode === "plan" ? "Plan: advises and delegates, but cannot save routines or raise approvals." : "Acts freely and can raise an approval when it proposes a write. Auto and Default behave the same in this build; only Plan changes what the seat may do."}</p>
    </div>
    <div className="caps-group">
      <label className="caps-label">Tool loop</label>
      <label className="tool-row">
        <input disabled={writeBlocked} type="checkbox" checked={caps.toolLoop} onChange={e => setCaps({ ...caps, toolLoop: e.target.checked })} />
        <span className="tool-row-main"><b>Let the model call read-only tools</b><em>Calculator, clock, JSON, checksum, web_fetch and web_search when configured. The answer arrives after the loop finishes, not token-by-token. No shell, no writes.</em></span>
        <span className={`chip ${caps.toolLoop ? "ran" : "idle"}`}><i />{caps.toolLoop ? "on" : "off"}</span>
      </label>
      <label className="tool-row">
        <input disabled={writeBlocked} type="checkbox" checked={caps.captureMemory} onChange={e => setCaps({ ...caps, captureMemory: e.target.checked })} />
        <span className="tool-row-main"><b>Propose org memories</b><em>Spec 48 — after each reply, one bounded pass may propose what this conversation decided. Candidates wait in the thread for a person; nothing is written until saved.</em></span>
        <span className={`chip ${caps.captureMemory ? "ran" : "idle"}`}><i />{caps.captureMemory ? "on" : "off"}</span>
      </label>
    </div>
    <div className="caps-group">
      <label className="caps-label">May reach</label>
      {teammates.length === 0 ? <p className="caps-help">No teammates. Delegation tools disappear from this agent until it joins a team.</p> : (
        <div className="reach">
          {(["consult", "handoff"] as const).map(kind => {
            const key = kind === "consult" ? "canConsult" : "canHandoffTo";
            const allowed = caps[key].includes("*") ? teammates.map(t => t.id) : caps[key];
            return <div className="reach-col" key={kind}>
              <div className="reach-head"><b>{kind === "consult" ? "Consult" : "Hand off to"}</b><button disabled={writeBlocked} type="button" onClick={() => everyone(key, allowed.length !== teammates.length)}>{allowed.length === teammates.length ? "None" : "Everyone"}</button></div>
              {teammates.map(t => <label key={t.id} className="reach-row"><input disabled={writeBlocked} type="checkbox" checked={allowed.includes(t.id)} onChange={e => setList(key, e.target.checked, t.id)} /><span>{t.name}</span><em>{t.role}</em></label>)}
            </div>;
          })}
        </div>
      )}
    </div>
    <div className="caps-group caps-row">
      <div><label className="caps-label">Effort</label><div className="seg">{(["low", "medium", "high"] as const).map(e => <button disabled={writeBlocked} type="button" key={e} className={caps.effort === e ? "on" : ""} onClick={() => setCaps({ ...caps, effort: e })}>{e}</button>)}</div><span className="caps-note">{tokenBudgetFor(caps as unknown as ToolCaps)} tokens per reply — a reasoning model can spend them all before it answers.</span></div>
      <div><label className="caps-label" htmlFor="mturns">Max turns</label><input disabled={writeBlocked} id="mturns" type="number" min={1} max={25} value={caps.maxTurns ?? 8} onChange={e => setCaps({ ...caps, maxTurns: Math.max(1, Math.min(25, Number(e.target.value) || 1)) })} /></div>
      <div><label className="caps-label" htmlFor="mtokens">Max tokens</label><input disabled={writeBlocked} id="mtokens" type="number" min={128} max={8192} step={64} value={caps.modelParams.maxTokens ?? ""} placeholder="server default" onChange={e => setCaps({ ...caps, modelParams: { ...caps.modelParams, maxTokens: e.target.value ? Number(e.target.value) : undefined } })} /></div>
    </div>
    <div className="caps-group">
      <label className="caps-label">Skills</label>
      <p className="caps-help">A skill is a named block of instructions added to this agent&apos;s system prompt. It changes how a reply is written. It cannot grant a tool, and the server drops any name that is not in the registry.</p>
      {SKILL_REGISTRY.map(s => <label key={s.id} className={`tool-row ${s.available ? "" : "off"}`} title={s.available ? s.description : s.whyUnavailable}>
        <input type="checkbox" disabled={writeBlocked || (!s.available)} checked={caps.skills.includes(s.id)} onChange={() => toggleSkill(s.id)} />
        <span className="tool-row-main"><b>{s.label}</b><em>{s.available ? s.description : s.whyUnavailable}</em></span>
        <span className={`chip ${s.available ? "azure" : "idle"}`}><i />{s.available ? s.kind : "unavailable"}</span>
      </label>)}
    </div>
    <div className="caps-group">
      <label className="caps-label">MCP servers</label>
      <p className="caps-help">{mcpSummary(caps as unknown as ToolCaps, { transportWired: false })}</p>
      {caps.mcpServers.map((srv, i) => <div className="mcp-row" key={`${srv.name}-${i}`}>
        <input disabled={writeBlocked} value={srv.name} maxLength={40} aria-label={`Server ${i + 1} name`} placeholder="server name" onChange={e => setCaps({ ...caps, mcpServers: caps.mcpServers.map((s, j) => j === i ? { ...s, name: e.target.value } : s) })} />
        <select disabled={writeBlocked} value={srv.transport} aria-label={`Server ${i + 1} transport`} onChange={e => setCaps({ ...caps, mcpServers: caps.mcpServers.map((s, j) => j === i ? { ...s, transport: e.target.value } : s) })}><option value="stdio">stdio</option><option value="http">http</option></select>
        {srv.transport === "http" && <label className="caps-label"><input disabled={writeBlocked} type="checkbox" checked={srv.ephemeralSession === true}
          onChange={e => setCaps({ ...caps, mcpServers: caps.mcpServers.map((s, j) => j === i ? { ...s, ephemeralSession: e.target.checked, modelSession: e.target.checked && s.modelSession === true } : s) })} />Use a session for Tools</label>}
        {srv.transport === "http" && srv.ephemeralSession && <label className="caps-label"><input disabled={writeBlocked} type="checkbox" checked={srv.modelSession === true}
          onChange={e => setCaps({ ...caps, mcpServers: caps.mcpServers.map((s, j) => j === i ? { ...s, modelSession: e.target.checked } : s) })} />Also allow model-selected reads when the tool loop is on</label>}
        <button disabled={writeBlocked} type="button" className="icon-btn" aria-label={`Remove ${srv.name || "server"}`} onClick={() => setCaps({ ...caps, mcpServers: caps.mcpServers.filter((_, j) => j !== i) })}><X size={15} /></button>
      </div>)}
      <div><button type="button" className="ghost" disabled={writeBlocked || (caps.mcpServers.length >= 6)} onClick={() => setCaps({ ...caps, mcpServers: [...caps.mcpServers, { name: "", transport: "stdio" }] })}><Plus size={14} />Add server</button></div>
    </div>
    <p className="caps-help">Active tools: {resolveTools(caps as unknown as ToolCaps, { hasTeam: teammates.length > 0 }).join(", ") || "none"} · skills: {resolveSkills(caps.skills).map(s => s.label).join(", ") || "none"}</p>
  </div>;
}

function AgentDialog({ agent, team, tierActive, profiles, teammates, toolNotes, busy, act, onClose, onAskDelete, inbox, origin, notify }: { agent: Agent; team: Team | null; tierActive: boolean; profiles: Profile[]; teammates: { id: string; name: string; role: string }[]; toolNotes: Record<string, string>; busy: boolean; act: (a: string, p?: Record<string, unknown>, s?: string) => Promise<unknown>; onClose: () => void; onAskDelete: (target: DestructiveTarget) => void; inbox: InboxRow | null; origin: string; notify: (t: string) => void }) {
  const writeBlocked = useContext(ReadOnlyWorkspace);
  const [inboxSenders, setInboxSenders] = useState("");
  const [name, setName] = useState(agent.name);
  const [role, setRole] = useState(agent.role);
  const [instructions, setInstructions] = useState(agent.instructions);
  const [provider, setProvider] = useState(agent.provider);
  const [caps, setCaps] = useState<Capabilities>(agent.capabilities);
  const [section, setSection] = useState<"identity" | "capabilities">("identity");
  const [hire, setHire] = useState({ name: "", role: "", reportsTo: "" });
  const isLead = team?.leadAgentId === agent.id;
  return <AccessibleDialog labelledBy="agent-settings-title" onDismiss={onClose}>
      <div className="dialog-top"><span className="mark"><SlidersHorizontal size={14} /></span><h2 id="agent-settings-title">{agent.name} settings</h2><button type="button" data-dialog-initial-focus className="icon-btn x" onClick={onClose} aria-label="Close"><X size={15} /></button></div>
      <form onSubmit={e => { e.preventDefault(); act("updateAgent", { agentId: agent.id, name, role, instructions, provider, capabilities: caps }, "Agent saved"); }}>
        <div className="field"><label htmlFor="sn">Name</label><input disabled={writeBlocked} id="sn" value={name} maxLength={40} required onChange={e => setName(e.target.value)} /></div>
        <div className="field"><label htmlFor="sr">Role</label><input disabled={writeBlocked} id="sr" value={role} maxLength={80} required onChange={e => setRole(e.target.value)} /></div>
        <div className="field"><label htmlFor="si">Instructions</label><textarea disabled={writeBlocked} id="si" rows={4} value={instructions} onChange={e => setInstructions(e.target.value)} /></div>
        <div className="field"><label htmlFor="sp">Chat model</label><select disabled={writeBlocked} id="sp" value={provider} onChange={e => setProvider(e.target.value)}><option value="auto">Auto · first configured model</option>{profiles.map(p => <option key={p.name} value={p.name}>{p.label} · {p.model}{p.configured ? "" : " · no key"}</option>)}<option value="local">Local · no model</option></select></div>
        <div className="seg dialog-tabs" role="group" aria-label="Section">
          <button type="button" className={section === "identity" ? "on" : ""} onClick={() => setSection("identity")}>Identity</button>
          <button type="button" className={section === "capabilities" ? "on" : ""} onClick={() => setSection("capabilities")}><ListChecks size={13} />Capabilities</button>
        </div>
        {section === "capabilities" ? <CapabilitiesEditor caps={caps} setCaps={setCaps} teammates={teammates} toolNotes={toolNotes} /> : null}
        <div className="dialog-actions">      <div className="caps-group">
        <label className="caps-label">Inbox (spec 55)</label>
        {inbox
          ? <div className="stack">
              <div className="field"><label>Inbound webhook</label>{inbox.token ? <><div className="code"><div className="code-bar"><span className="code-lang">POST {inbox.slug}@inbox</span><CopyBtn text={`${origin}/api/inbox/${inbox.token}`} label="Copy URL" /></div><pre><code>{origin}/api/inbox/{inbox.token}</code></pre></div><span className="hint">Point an inbound-parse provider (or any automation) here with {"{"} from, subject, text, messageId {"}"}. The reply runs through the same path as chat.</span></> : <span className="hint">The inbound URL is available to authorized workspace operators and owners.</span>}</div>
              <div className="field"><label>Allowed senders<span className="mono">comma-separated · empty = nobody inbound</span></label><input disabled={writeBlocked} value={inboxSenders} onChange={e => setInboxSenders(e.target.value)} placeholder="owner@example.com" /></div>
              <div className="row-actions">
                <button className="ghost" type="button" disabled={writeBlocked || busy} onClick={() => act("updateInbox", { inboxId: inbox.id, enabled: !inbox.enabled }, inbox.enabled ? "Inbox paused" : "Inbox resumed")}>{inbox.enabled ? "Pause" : "Resume"}</button>
                <button className="ghost" type="button" disabled={writeBlocked || busy} onClick={() => { const list = inboxSenders.split(",").map(s => s.trim()).filter(Boolean); if (!list.length) { notify("Type at least one allowed sender first."); return; } act("updateInbox", { inboxId: inbox.id, allowedSenders: list }, "Allow-list saved"); }}>Save allow-list</button>
                <button className="ghost solid-fault" type="button" disabled={writeBlocked || busy} onClick={() => onAskDelete({ kind: "inbox", id: inbox.id, name: `Inbox · ${agent.name}` })}>Delete inbox</button>
              </div>
            </div>
          : <div>
              <p className="hint">Give this seat its own inbound door: a webhook URL only it answers, so mail and automations reach the seat — not just an organisation. Empty allow-list refuses everybody (the safe default).</p>
              <button className="ghost" type="button" disabled={writeBlocked || busy} onClick={async () => { const r = (await act("createInbox", { agentId: agent.id })) as { token?: string } | null; if (r?.token) notify("Inbox opened — the URL is on this panel now."); }}>Open inbox</button>
            </div>}
      </div>
      <button className="primary" type="submit" disabled={writeBlocked || busy}>Save</button></div>
      </form>
      {team && <div className="dialog-hire">
        <h3>Add a teammate as {agent.name}</h3>
        <div className="hire-row">
          <input disabled={writeBlocked} aria-label="New seat name" placeholder="Name" maxLength={40} value={hire.name} onChange={e => setHire({ ...hire, name: e.target.value })} />
          <input disabled={writeBlocked} aria-label="New seat role" placeholder="What it owns" maxLength={80} value={hire.role} onChange={e => setHire({ ...hire, role: e.target.value })} />
          <select disabled={writeBlocked} className="org-select" aria-label="New seat reports to" value={hire.reportsTo} onChange={e => setHire({ ...hire, reportsTo: e.target.value })}>
            <option value="">Reports to {agent.name}</option>
            {teammates.map(m => <option key={m.id} value={m.id}>Reports to {m.name}</option>)}
            <option value="none">Top of the chart</option>
          </select>
        </div>
        <button className="ghost" type="button" disabled={writeBlocked || (busy || !hire.name.trim() || !hire.role.trim())} onClick={async () => { const reportsTo = hire.reportsTo === "none" ? null : hire.reportsTo || agent.id; if (await act("createAgent", { name: hire.name.trim(), role: hire.role.trim(), provider: agent.provider, teamId: team.id, managerId: reportsTo, onBehalfOf: agent.id }, `${hire.name.trim()} joins ${team.name}`)) setHire({ name: "", role: "", reportsTo: "" }); }}><Plus size={14} />Create inside {team.name}</button>
        <p className="hint">{!tierActive ? `No creator seat is designated, so staffing is not gated yet — any seat could do this. Choose one in Settings › Workspace to enforce the rule.` : isLead ? `${agent.name} leads ${team.name}, so the seat is created inside this organisation only: it can be asked and can ask here, and it reaches no seat in another company.` : `${agent.name} is not the lead of ${team.name}, so the server refuses this and names the seat that may.`}</p>
      </div>}
      <hr className="dialog-rule" />
      <div className="kv"><span>{agent.status === "ACTIVE" ? "Active now" : "Paused now"}</span><button type="button" className="ghost push" disabled={writeBlocked || busy} onClick={() => act("updateAgent", { agentId: agent.id, status: agent.status === "ACTIVE" ? "PAUSED" : "ACTIVE" }, agent.status === "ACTIVE" ? "Paused" : "Resumed")}>{agent.status === "ACTIVE" ? <Pause size={14} /> : <Play size={14} />}{agent.status === "ACTIVE" ? "Pause" : "Resume"}</button></div>
      <div className="kv"><span style={{ color: "var(--ink-2)" }}>Deleting removes the agent from the board</span><button type="button" className="ghost danger push" disabled={writeBlocked || busy} onClick={() => onAskDelete({ kind: "agent", id: agent.id, name: agent.name })}><Trash2 size={14} />Delete agent</button></div>
  </AccessibleDialog>;
}

/** Segmented tabs that divide one sidebar panel into sections; counts come from stored rows. */
function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { id: T; label: string; count?: number }[] }) {
  return <div className="sp-tabs" role="tablist">{items.map(i => <button key={i.id} role="tab" aria-selected={value === i.id} className={value === i.id ? "on" : ""} onClick={() => onChange(i.id)}>{i.label}{i.count !== undefined && <span>{i.count}</span>}</button>)}</div>;
}

/**
 * Organisation management: rename/describe a team, see its chart, set each seat's reporting line,
 * add or remove seats, and place benched agents. Every control is one server action; the server
 * rejects loops and cross-team managers, so the UI only offers what is valid to try.
 */
function OrgManager({ tab, team, sel, agents, teams, busy, act, onOpen, onNewTeam, onAskDelete, onDraft, onChannel, posts }: {
  tab: "teams" | "bench"; team: Team | undefined; sel: string | null; agents: Agent[]; teams: Team[]; busy: boolean;
  act: (action: string, payload?: Record<string, unknown>, say?: string) => Promise<unknown>;
  onOpen: (id: string) => void; onNewTeam: () => void; onAskDelete: (id: string, name: string) => void; onDraft: () => void;
  onChannel: (teamId: string) => void; posts: (teamId: string) => number;
}) {
  const writeBlocked = useContext(ReadOnlyWorkspace);
  const [addId, setAddId] = useState("");
  if (tab === "bench") {
    const bench = agents.filter(a => !a.teamId);
    return <div className="pane">
      <div className="pane-head"><div><h1>Bench</h1><p>Agents that are not on a team. Place one on a team and it gains teammates it can consult.</p></div></div>
      {bench.length ? <div className="rows">{bench.map(a => <div className={`row ${sel === a.id ? "row-focus" : ""}`} key={a.id}>
        <span className="row-face"><FaceIcon agent={a} /></span>
        <span className="row-main"><strong>{a.name}</strong><span>{a.role}</span></span>
        <span className="row-actions">
          <select className="org-select" aria-label={`Move ${a.name} to a team`} value="" disabled={writeBlocked || (busy || !teams.length)} onChange={e => { if (e.target.value) void act("assignAgent", { agentId: a.id, teamId: e.target.value, managerId: null }, `${a.name} joined the team`); }}>
            <option value="">{teams.length ? "Move to team…" : "No teams yet"}</option>
            {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <button className="ghost" onClick={() => onOpen(a.id)}>Open</button>
        </span>
      </div>)}</div> : <div className="blank"><h3>Everyone is placed</h3><p>Every agent belongs to a team.</p></div>}
      {!teams.length && <div className="blank" style={{ marginTop: 16 }}><h3>Create a team first</h3><p>A team is where agents share context and reporting lines.</p><button disabled={writeBlocked} className="primary" onClick={onNewTeam}><Plus size={14} />New team</button></div>}
    </div>;
  }
  if (!team) return <div className="pane"><div className="blank"><h3>No team selected</h3><p>Create a team, or have an agent draft a whole organisation for you.</p><div className="blank-actions"><button disabled={writeBlocked} className="primary" onClick={onNewTeam}><Plus size={14} />New team</button><button disabled={writeBlocked} className="ghost" onClick={onDraft}><Sparkles size={14} />Draft with an agent</button></div></div></div>;

  const members = agents.filter(a => a.teamId === team.id);
  /** The same rule the server uses when a brief arrives, so this picker shows what is really in force. */
  const lead = resolveLead(members, team.leadAgentId);
  const others = agents.filter(a => a.teamId !== team.id);
  const teamName = (id: string | null) => teams.find(t => t.id === id)?.name;
  const roots = orgTree(members.map(a => ({ name: a.name, role: a.role, instructions: a.role, reportsTo: agents.find(b => b.id === a.managerId && b.teamId === team.id)?.name ?? null })));
  const lines = members.filter(a => a.managerId).length;
  return <div className="pane org-pane">
    <div className="pane-head">
      <div className="org-title">
        <input disabled={writeBlocked} className="org-name" key={`n${team.id}${team.name}`} defaultValue={team.name} maxLength={60} aria-label="Team name" onBlur={e => { const name = e.target.value.trim(); if (name && name !== team.name) void act("updateTeam", { teamId: team.id, name }, "Team renamed"); else e.target.value = team.name; }} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />
        <textarea disabled={writeBlocked} className="org-brief" key={`b${team.id}${team.brief}`} defaultValue={team.brief} rows={2} maxLength={400} placeholder="What is this team for?" aria-label="Team brief" onBlur={e => { const brief = e.target.value.trim(); if (brief !== team.brief) void act("updateTeam", { teamId: team.id, brief }, "Team brief saved"); }} />
      </div>
      <div className="push" />
      <button disabled={writeBlocked} className="ghost" onClick={onDraft}><Sparkles size={15} />Draft with an agent</button>
      <button disabled={writeBlocked} className="ghost danger" onClick={() => onAskDelete(team.id, team.name)}><Trash2 size={15} />Delete team</button>
    </div>
    <div className="org-strip">
      <span><b className="mono">{members.length}</b> seat{members.length === 1 ? "" : "s"}</span>
      <span><b className="mono">{lines}</b> reporting line{lines === 1 ? "" : "s"}</span>
      <span><b className="mono">{members.filter(a => a.status === "ACTIVE").length}</b> active</span>
      <span><b className="mono">{roots.length}</b> top-level</span>
    </div>

    <div className="org-roles">
      <label className="org-reports"><span>Briefs go to</span>
        <select className="org-select" aria-label="Organisation lead" value={lead?.id ?? ""} disabled={writeBlocked || (busy || !members.length)}
          onChange={e => { const pick = members.find(m => m.id === e.target.value); if (pick) void act("assignOrgLead", { teamId: team.id, agentId: pick.id }, `${pick.name} now leads ${team.name}`); }}>
          <option value="">{lead ? `${lead.name} · top of the chart` : "no seat to lead"}</option>
          {members.map(m => <option key={m.id} value={m.id}>{m.name} — {m.role}</option>)}
        </select>
      </label>
      <span className="push" />
      <button className="ghost" onClick={() => onChannel(team.id)}><MessageSquare size={15} />Channel<span className="mono">{posts(team.id)}</span></button>
    </div>

    <h2 className="pane-h2">Chart<span className="mono">{members.length}</span></h2>
    {members.length ? <div className="org-chart org-chart-lg">{roots.map(node => <OrgBranch key={node.name} node={node} depth={0} onPick={name => { const a = members.find(m => m.name === name); if (a) onOpen(a.id); }} />)}</div>
      : <div className="blank"><h3>This team is empty</h3><p>Add an agent below, or draft a full organisation with an agent.</p></div>}

    <h2 className="pane-h2">Seats &amp; reporting<span className="mono">{members.length}</span></h2>
    {members.length > 0 && <div className="rows">{members.map(a => <div className="row org-seat" key={a.id}>
      <span className="row-face"><FaceIcon agent={a} /></span>
      <span className="row-main"><strong>{a.name}{a.status !== "ACTIVE" && <em className="org-paused"> paused</em>}</strong><span>{a.role}</span></span>
      <span className="row-actions">
        <label className="org-reports"><span>Reports to</span>
          <select className="org-select" value={a.managerId && members.some(m => m.id === a.managerId) ? a.managerId : ""} disabled={writeBlocked || busy} onChange={e => void act("assignAgent", { agentId: a.id, teamId: team.id, managerId: e.target.value || null }, "Reporting line saved")}>
            <option value="">No one (top of team)</option>
            {members.filter(m => m.id !== a.id).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <button className="ghost" onClick={() => onOpen(a.id)}>Open</button>
        <button className="icon-btn" title={`Remove ${a.name} from this team`} aria-label={`Remove ${a.name} from this team`} disabled={writeBlocked || busy} onClick={() => void act("assignAgent", { agentId: a.id, teamId: null, managerId: null }, `${a.name} moved to the bench`)}><X size={15} /></button>
      </span>
    </div>)}</div>}

    <h2 className="pane-h2">Add a seat</h2>
    <div className="org-add">
      <select className="org-select" aria-label="Agent to add" value={addId} onChange={e => setAddId(e.target.value)} disabled={writeBlocked || (!others.length)}>
        <option value="">{others.length ? "Choose an agent…" : "Every agent is already here"}</option>
        {others.map(a => <option key={a.id} value={a.id}>{a.name} — {a.role}{a.teamId ? ` (from ${teamName(a.teamId)})` : " (bench)"}</option>)}
      </select>
      <button className="primary" disabled={writeBlocked || (busy || !addId)} onClick={async () => { if (await act("assignAgent", { agentId: addId, teamId: team.id, managerId: null }, "Seat added")) setAddId(""); }}><Plus size={14} />Add to team</button>
    </div>
  </div>;
}
