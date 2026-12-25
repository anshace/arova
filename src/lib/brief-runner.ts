import { CHANNEL_OCCURRENCE_PREFIX } from "./channels/channel-occurrence.ts";
import { withRunAttempt, type RunQueueClaim } from "./queue-run-ownership.ts";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { delegations, runs, runSteps, teams } from "@/db/schema";
import { estimateTokens, loadProfiles, requestCompletion, resolveForAgent, type ModelMessage } from "@/lib/model-gateway";
import { allowsAction, normaliseCapabilities, resolveTools, tokenBudgetFor } from "@/lib/tools";
import { mentionConsult, parseTurn, resolvePeer } from "@/lib/orchestration";
import { briefConsultQuestion, budgetStopRow, noReportStopRow, summarisePost, summonCeiling } from "@/lib/channel";
import { splitReasoning } from "@/lib/markdown";
import { audit } from "@/lib/audit";
import { finishRun } from "@/lib/run-contract";
import { drizzleRunStore } from "@/lib/run-contract-drizzle";
import { dailyCallLimit, overQuota, recordUsage } from "@/lib/budget";
import { ensureAgentVersion } from "@/lib/versions-drizzle";
import { board } from "@/lib/board-payload";
import { callsToday, channelTurns, chatMessages, maxDelegations, notifyChannels, peersOf, postToChannel, quotaReply, recallMemories, savedSkillsBlock, streamTimeoutMs, type ChatAgent, type Peer, type Reply } from "@/lib/board-core";
import { consultPeer, integrateMessages, routeDecision } from "@/lib/chat-runner";
import { receiveBriefReport } from "@/lib/brief-report";
import { commitBriefReport, readBriefRunState, type BriefRunState } from "@/lib/brief-lifecycle";

/** A summons answers the question it was asked and does not run a chain of its own. */
const NO_SUB_CONSULT = Number.MAX_SAFE_INTEGER;

/** A run's summary line is printed as plain text on the board, so markup is dropped and a cut lands on a word. */
const plainLine = (text: string, limit = 280) => {
  const t = text.replace(/(\*\*|__|`)/g, "").replace(/\s+/g, " ").trim();
  return t.length <= limit ? t : `${t.slice(0, limit).replace(/\s\S*$/, "")}…`;
};

export type TeamRow = typeof teams.$inferSelect;

/**
 * A brief to an organisation's lead, streamed. This is what Feature 11 exists for: the
 * coordination becomes the record instead of a fold inside one reply. Every summons the lead makes
 * is posted as its own channel row, authored by that seat, with a `delegations` row pointing at
 * that post; the lead's report names the posts it built on. `MAX_DELEGATIONS` caps the summons and
 * the daily budget is re-checked before every call, because a brief that stops silently would read
 * as a team that finished.
 */
/**
 * Runs one brief to an organisation's lead to completion. `send` receives the frames and
 * `isClosed` is polled so a reader that went away still gets its partial stored; a trigger
 * passes a no-op sink and never-closed answer, and the same code path serves both.
 */
export async function runBrief(workspaceId: string, team: TeamRow, lead: ChatAgent, asked: string, send: (payload: Record<string, unknown>) => void, isClosed: () => boolean, initiator: "person" | "trigger" = "person", signal?: AbortSignal, idempotencyKey?: string, queueClaim?: RunQueueClaim): Promise<{ runId: string; status: string; summary: string }> {
  const NL = String.fromCharCode(10);
  const briefId = crypto.randomUUID();
  const leadVersionId = await ensureAgentVersion(lead);
  const [run] = await withRunAttempt(db, workspaceId, queueClaim, tx => tx.insert(runs).values({ workspaceId, agentId: lead.id, agentVersionId: leadVersionId, title: `Brief · ${team.name}`, status: "RUNNING", summary: asked.slice(0, 240), initiator, idempotencyKey, startedAt: new Date() })
    .onConflictDoNothing({ target: [runs.workspaceId, runs.idempotencyKey] }).returning());
  if (!run) {
    // Only the originating channel may recover this result from its own completed receipt.
    if (idempotencyKey?.startsWith(CHANNEL_OCCURRENCE_PREFIX)) return { runId: "", status: "UNKNOWN", summary: "The channel occurrence is unconfirmed." };
    // A retry of the same inbound request: return the run already on record instead of buying it twice.
    const [existing] = await db.select().from(runs)
      .where(and(eq(runs.workspaceId, workspaceId), eq(runs.idempotencyKey, idempotencyKey ?? ""))).limit(1);
    return { runId: existing?.id ?? "", status: existing?.status ?? "UNKNOWN", summary: existing?.summary ?? "" };
  }
  const step = (title: string, detail = "") => db.insert(runSteps).values({ workspaceId, runId: run.id, title, detail });
  // What the caller is told when it is not a browser: a trigger needs an outcome to answer with.
  const outcome = { runId: run.id, status: "RUNNING" as string, summary: "" };
  const durable: { state: BriefRunState | null } = { state: null };
  const missingRun = (): BriefRunState => ({ status: "UNKNOWN", summary: "The stored run is no longer available." });
  const setOutcome = (status: string, summary: string, notify = false) => {
    outcome.status = status;
    outcome.summary = summary;
    if (notify) void notifyChannels(workspaceId, team.id, { kind: "run", title: "Brief · " + team.name, status, summary, agentName: lead.name, teamName: team.name, runId: run.id });
  };
  const finishRunForBrief = async (status: string, summary: string) => {
    if (durable.state) { setOutcome(durable.state.status, durable.state.summary); return; }
    // A stop or other terminal outcome that already landed owns the row, not this pass.
    if (await finishRun(drizzleRunStore, run.id, status, summary) === "already-finished") {
      const current = await readBriefRunState(db, workspaceId, run.id);
      durable.state = current && current.status !== "RUNNING" ? current : missingRun();
      setOutcome(durable.state.status, durable.state.summary);
      return;
    }
    setOutcome(status, summary, true);
  };
  const readerStopped = () => isClosed() || Boolean(signal?.aborted);
  const stopped = () => readerStopped() || durable.state !== null;
  // The board's Stop can land in another process. Recheck its durable RUNNING state at work
  // boundaries, without pretending an already-dispatched model request was interrupted.
  const checkStopped = async () => {
    if (durable.state) return true;
    let current: BriefRunState | null;
    try { current = await readBriefRunState(db, workspaceId, run.id); }
    catch { throw new Error("Could not verify the stored brief state."); }
    if (!current || current.status !== "RUNNING") durable.state = current ?? missingRun();
    return stopped();
  };
  const requireRunning = async () => { if (await checkStopped()) throw new Error("The brief is no longer running."); };
  const stopMetadata = () => ({
    incomplete: true,
    ...(durable.state?.status === "CANCELLED" || (!durable.state && readerStopped()) ? { stopped: true } : {}),
    ...(durable.state ? { runTerminalStatus: durable.state.status } : {}),
  });
  const postEvidence = async (reply: Reply, author: { id: string; name: string }) => {
    const row = await postToChannel(workspaceId, team.id, "assistant", { ...reply, metadata: { ...reply.metadata, briefId, runId: run.id } }, author);
    send({ type: "post", post: row });
    return row;
  };
  const post = async (reply: Reply, author: { id: string; name: string }) => {
    await requireRunning();
    return postEvidence(reply, author);
  };
  const leadSeat = { id: lead.id, name: lead.name };
  const summons: { peer: Peer; question: string; answer: string }[] = [];
  let routed = false, reportRequested = false, stopRecorded = false;
  /** Preserve known evidence and the actual terminal outcome without starting another request. */
  const stopBrief = async () => {
    if (stopRecorded) return;
    stopRecorded = true;
    // The reader may have left before we observed a durable state. Never write a stop notice
    // against an unknown run just to explain a disconnected browser.
    if (!durable.state) {
      try { await checkStopped(); }
      catch { await finishRunForBrief("CANCELLED", "The reader stopped; durable state could not be read."); return; }
    }
    if (durable.state?.status === "UNKNOWN" || durable.state?.status === "COMPLETED") { setOutcome(durable.state.status, durable.state.summary); return; }
    const gathered = summons.map(s => s.peer.name);
    const reason = durable.state ? "The stored brief is no longer running (" + durable.state.status + ")." : "The reader stopped the brief.";
    const observed = gathered.length
      ? gathered.length + " teammate post(s) are recorded above (" + gathered.join(", ") + ")."
      : "No teammate answer is recorded.";
    const reportNote = reportRequested ? " A dispatched report request may have finished; no completed report was posted." : " No completed report was posted.";
    try {
      await postEvidence({ content: reason + " " + observed + reportNote + " No further model call will start from this pass.", kind: "channel_gap", metadata: { ...stopMetadata(), summons: gathered } }, leadSeat);
      await step(durable.state ? "Stored brief stopped" : "Stopped by the reader", gathered.length + " post(s) gathered");
      await audit(workspaceId, lead.id, "brief.stopped", reason + " Work already posted stays.");
    } finally {
      await finishRunForBrief("CANCELLED", reason);
    }
  };

  try {
    await requireRunning();
    const profile = resolveForAgent(lead.provider, loadProfiles());
    send({ type: "start", provider: profile.name, label: profile.label, model: profile.model, runId: run.id, teamId: team.id });
    await step("Brief received", `${lead.name} leads ${team.name}`);
    if (profile.name === "local" || !profile.configured) {
      const reply: Reply = { content: `${profile.label} is selected for ${lead.name} but is not configured on this server, so the brief was not answered and no teammate was consulted. No model call was made.`, kind: "provider_error", metadata: { provider: profile.name, unconfigured: true } };
      await post(reply, leadSeat);
      await step("Not answered", "the lead has no usable provider");
      await finishRunForBrief("FAILED", "No provider was configured for the lead.");
      return outcome;
    }

    const caps = normaliseCapabilities(lead.capabilities);
    const peers = await peersOf(workspaceId, lead);
    const granted = resolveTools(caps, { hasTeam: peers.length > 0 });
    const consultPeers = granted.includes("consult_teammate") ? peers.filter(p => allowsAction(caps, "consult_teammate", p.id)) : [];
    // The channel's own history, so a second brief inherits the first one's posts, plus what
    // this org recorded: the record and the memory are different things and both are shown.
    const memory = await recallMemories(workspaceId, team.id, asked);
    const chat = chatMessages(lead, await channelTurns(workspaceId, team.id), profile, consultPeers, team.name, memory.block || undefined, false, await savedSkillsBlock(workspaceId, lead));
    const ceiling = summonCeiling({ envMax: maxDelegations(), seatMaxTurns: caps.maxTurns });
    let remaining = consultPeers;

    /** The row that admits the brief was cut short, then the stop. */
    const stopShort = async (unasked: Peer[]) => {
      const calls = await callsToday(workspaceId, profile.name);
      const row = budgetStopRow({ asked: summons.map(s => s.peer.name), unasked: unasked.map(p => p.name), calls, limit: dailyCallLimit() });
      if (row) await post(row, leadSeat);
      else await post(quotaReply(profile), leadSeat);
      await step("Stopped at the budget", `${calls} of ${dailyCallLimit() || "no"} calls used · ${unasked.length} seat(s) not asked`);
      await finishRunForBrief("WAITING_FOR_TOOL", `The daily model budget stopped the brief with ${unasked.length} seat(s) unasked.`);
    };
    /** The other kind of stop: the summons are done, and the report is what the budget refused. */
    const stopWithoutReport = async () => {
      const calls = await callsToday(workspaceId, profile.name);
      const row = routed || summons.length
        ? noReportStopRow({ author: lead.name, posted: summons.map(s => s.peer.name), calls, limit: dailyCallLimit() })
        : quotaReply(profile);
      await post(row, leadSeat);
      await step("Stopped before the report", `${calls} of ${dailyCallLimit() || "no"} calls used · ${summons.length} post(s) landed`);
      await finishRunForBrief("WAITING_FOR_TOOL", "The daily model budget stopped the brief before the report was written.");
    };

    await requireRunning();

    for (let hop = 0; hop < ceiling && remaining.length; hop++) {
      await requireRunning();
      if (await overQuota(workspaceId, profile)) { await stopShort(remaining); return outcome; }
      await requireRunning();
      // A failed teammate supplied no routing context. A later hop can still try an unasked seat.
      const question = briefConsultQuestion(asked, summons);
      routed = true;
      let decision = await routeDecision(question, remaining, profile, workspaceId, { consult: true, handoff: false, approval: false, build: false }, signal, [], requireRunning);
      await requireRunning();
      if (decision.action === "none" && hop === 0) {
        const named = mentionConsult(asked, remaining, lead.id);
        if (named) decision = { action: "consult", agent: named.agent, question: named.question };
      }
      const peer = decision.action === "consult" && decision.question ? resolvePeer(decision.agent ?? "", remaining, lead.id) : null;
      if (!peer || !decision.question) break;
      const question2 = decision.question;
      const peerProfile = resolveForAgent(peer.provider, loadProfiles());
      if (await overQuota(workspaceId, peerProfile)) { await stopShort(remaining); return outcome; }
      await requireRunning();
      await step(peer.name + " selected", question2.slice(0, 200));
      await requireRunning();
      send({ type: "consult", from: lead.name, to: peer.name, role: peer.role, question: question2 });
      if (stopped()) { await stopBrief(); return outcome; }
      let answer = "";
      try {
        // A summons answers the question it was asked: it does not run a chain of its own, so
        // one brief stays inside the calls it planned no matter how the peer is configured.
        answer = await consultPeer(workspaceId, leadSeat, peer, question2, { depth: NO_SUB_CONSULT, ceiling: 0, visited: [lead.id, ...summons.map(s => s.peer.id), peer.id], send: () => {}, signal, beforeRequest: requireRunning });
      } catch {
        // A stop is not a gap in the org's answer, and it must not be stored as one.
        if (await checkStopped()) { await stopBrief(); return outcome; }
        await post({ content: ["Asked " + peer.name + ": " + question2, peer.name + " did not answer. Nothing from that seat is part of this report."].join(NL), kind: "channel_gap", metadata: { askedPeer: peer.name, failed: true } }, leadSeat);
        await step(peer.name + " did not answer", "No teammate response was received.");
        remaining = remaining.filter(p => p.id !== peer.id);
        continue;
      }
      // If stop landed during the call, the observed answer is still evidence, not a new call.
      const afterStop = await checkStopped();
      if (durable.state?.status === "UNKNOWN" || durable.state?.status === "COMPLETED") { await stopBrief(); return outcome; }
      const row = await postEvidence({ content: answer, kind: "channel_post", metadata: { question: question2, askedBy: lead.name, provider: peerProfile.name, model: peerProfile.model, ...(afterStop ? { ...stopMetadata(), observedAfterStop: true } : {}) } }, { id: peer.id, name: peer.name });
      await db.insert(delegations).values({ workspaceId, messageId: row.id, fromAgentId: lead.id, toAgentId: peer.id, question: question2, answer, model: peerProfile.model, inputTokens: estimateTokens(question2), outputTokens: estimateTokens(answer) });
      summons.push({ peer, question: question2, answer });
      remaining = remaining.filter(p => p.id !== peer.id);
      if (afterStop || await checkStopped()) { await stopBrief(); return outcome; }
    }

    await requireRunning();
    if (await overQuota(workspaceId, profile)) { await stopWithoutReport(); return outcome; }
    let messages: ModelMessage[] = chat;
    for (const s of summons) messages = integrateMessages(messages, s.peer, s.question, s.answer);
    await requireRunning();
    const reportProvider = { provider: profile.name, model: profile.model };
    const reportContext = { usedPeers: summons.map(s => s.peer.name), ...(memory.provenance.count ? { memory: memory.provenance } : {}) };
    const retainStoppedReport = async (text: string) => {
      if (!text.trim() || durable.state?.status === "UNKNOWN" || durable.state?.status === "COMPLETED") { await stopBrief(); return; }
      try {
        await postEvidence({ content: text.trim(), kind: "message", metadata: { ...reportProvider, ...reportContext, ...stopMetadata(), observedAfterStop: true } }, leadSeat);
        await step("Report retained after stop", "Observed report text was stored as partial, not a completed synthesis.");
      } finally {
        await finishRunForBrief("CANCELLED", "The brief stopped while the report was in flight; observed text was retained as partial.");
      }
    };
    const received = await receiveBriefReport({
      request: async () => {
        await requireRunning();
        reportRequested = true;
        return requestCompletion({ profile, messages, maxTokens: tokenBudgetFor(caps), stream: true, timeoutMs: streamTimeoutMs(), signal });
      },
      onText: text => send({ type: "delta", text }),
      stopped,
      inputTokens: estimateTokens(messages.map(m => m.content).join("")),
      metadata: reportProvider,
      partialContext: reportContext,
      recordUsage: (input, output, exact) => recordUsage(workspaceId, profile.name, input, output, exact),
      persistInterrupted: async ({ reply, status, summary }) => {
        if (await checkStopped()) {
          if (reply.metadata.incomplete) await retainStoppedReport(reply.content);
          else await stopBrief();
          return;
        }
        // Partial text is evidence even if a stop races this post; no successful report is claimed.
        if (reply.metadata.incomplete) await postEvidence(reply, leadSeat);
        else await post(reply, leadSeat);
        await finishRunForBrief(status, summary);
      },
    });
    if (!received) return outcome;
    const { text: answer, finish } = received;
    if (await checkStopped()) { await retainStoppedReport(answer); return outcome; }
    const cleaned = parseTurn(answer.trim());
    const finalText = (cleaned.text || (cleaned.consult ? `I asked ${cleaned.consult.agent}: ${cleaned.consult.question}` : "")).trim();
    if (!finalText) throw new Error("Provider returned no text");
    // The report line names the posts it stands on, so the stored row is self-describing.
    const report = summarisePost({ author: lead.name, used: summons.map(s => s.peer.name) });
    const truncated = finish === "length";
    const reply: Reply = {
      content: report.content + NL + NL + finalText,
      kind: "channel_summary",
      metadata: { ...report.metadata, ...reportProvider, ...(memory.provenance.count ? { memory: memory.provenance } : {}), ...(truncated ? { incomplete: true, truncated: true } : {}) },
    };
    // A completed status and its successful synthesis must land together. If a board Stop
    // wins the exact RUNNING predicate, retain the observed answer without a completed claim.
    const said = splitReasoning(finalText).rest.trim();
    const summary = said ? plainLine(said) : "The lead wrote reasoning and no answer followed. The channel keeps exactly what it produced.";
    if (await checkStopped()) { await retainStoppedReport(answer); return outcome; }
    let committed: Awaited<ReturnType<typeof commitBriefReport>>;
    try {
      committed = await commitBriefReport(db, { workspaceId, runId: run.id, teamId: team.id, briefId, author: leadSeat, reply, summary, stepDetail: said.length + " characters from " + profile.model });
    } catch {
      // If the transaction's result was uncertain, consult the durable row rather than duplicating
      // a possibly committed report. A genuine stop still preserves the observed text as partial.
      if (await checkStopped()) { await retainStoppedReport(answer); return outcome; }
      throw new Error("The final brief report could not be stored.");
    }
    if (!committed) {
      const current = await readBriefRunState(db, workspaceId, run.id);
      durable.state = current && current.status !== "RUNNING" ? current : missingRun();
      await retainStoppedReport(answer);
      return outcome;
    }
    setOutcome("COMPLETED", summary, true);
    try { send({ type: "post", post: committed }); } catch { /* the committed report remains on record */ }
  } catch (error) {
    // The abort is the reader's own action, not a blank in the org's work to report as a failure.
    if (stopped()) { await stopBrief(); return outcome; }
    // A terminal board state may have landed while the in-flight call failed.
    try { if (await checkStopped()) { await stopBrief(); return outcome; } } catch { /* DB read failure: no further model work starts. */ }
    const why = error instanceof Error ? error.message : "unknown error";
    console.error("Org brief failed", team.name, why);
    try {
      await post({ content: `The brief to ${lead.name} did not complete (${why}). Anything that had already been posted is still in this channel.`, kind: "provider_error", metadata: { detail: why } }, leadSeat);
    } catch { /* the row cannot be written either; the run says it below */ }
    await finishRunForBrief("FAILED", why.slice(0, 280));
    send({ type: "error", error: why });
  }
  return outcome;
}

/** The same brief, streamed to a browser. A reader who leaves aborts the unary work in flight. */
export function streamBrief(workspaceId: string, team: TeamRow, lead: ChatAgent, asked: string, clientSignal?: AbortSignal) {
  const encoder = new TextEncoder();
  let closed = false;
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
      void runBrief(workspaceId, team, lead, asked, send, () => closed, "person", stop.signal).catch(error => {
        console.error("Org brief crashed", team.name, error instanceof Error ? error.message : "unknown error");
      }).finally(async () => {
        try { send({ type: "end", board: await board(workspaceId) }); } catch { /* client already gone */ }
        closed = true;
        try { controller.close(); } catch { /* already closed */ }
      });
    },
    cancel() { leave(); },
  });

  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" } });
}
