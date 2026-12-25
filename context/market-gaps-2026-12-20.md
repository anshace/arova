# Market gap audit and the new backlog — 2026-12-20

Author: full-web research + full-repo audit, performed 2026-12-20. This supersedes
`market-gaps-2026-11-23.md` as the working backlog: every gap it listed was either shipped as
spec 42–56 or is carried forward below. Evidence for every market claim is in
`market-deep-dives/09-december-research-2026-12-20.md` (cited below as **dd09** with its part:
W1 personal agents · W2 self-hosted cohort · W3 standards/substrate · W4 enterprise · W5
control-plane UX · W6 capability vendors). Lines marked **(audit)** were verified in the tree
the same day; **(my judgement)** marks a ranking or reading that is interpretation, not a source.

Rough sizes assume one developer with an AI pair-programmer: **S** a day or less, **M** two to
five days, **L** one to three weeks, **XL** longer.

**Completed 2026-12-21.** A second research pass closed most of the first pass's unknowns, made
the thin specs concrete and added eight items (M44–M50 and the ntfy channel; specs 89–90). Every
change it made is marked "Part 4" and is sourced in dd09 Part 4.

---

## 1. What changed in the market since the last brief (2026-11-29 → 2026-12-20)

| Date | Signal | Evidence |
|---|---|---|
| Dec 10 | **Claude Duet left research preview** (Pro/Max/Ultra/Team, Mac app). Four stated improvements: finishes more of the work, interrupts less, integrates with other Claude products, shows more of what it is doing. | dd09-W1 A |
| Dec 14 | **Google shipped a new Gemini agent**: one continuous thread, a morning rundown, "stays quiet unless something is worth the nudge", plain-language control of what it watches, take over the screen, voice or one-tap approval. | dd09-W1 A |
| Dec 2–17 | **Dots got their own email address** (forward, CC, reply; on paid plans it emails third parties from its own address) and an **Apple Watch app**; on Plus since Dec 2. | dd09-W1 A |
| Dec 15–18 | **Grok Bot**: skills that carry files with edit history and rollback, screen-pick "Point and Chat", routines in **Code Mode**, admin switches per capability, an organisation-policy layer, fullscreen computer takeover, a Bot creating Bots. | dd09-W1 A |
| Dec 4 | **Cue** added inbound and outbound phone calls. | dd09-W1 C |
| Dec 19 | **OpenBot v1.3.0**: a per-run "parts not loaded" event, a `notSetUp` deployment answer, a separate prompt harness per model family. | dd09-W2 A |
| Dec 15–18 | **OpenClaw**: scheduled work resumes after a restart without repeating a write; approvals once / per session / per role; automation self-improvement; a Systems page with live load and memory. | dd09-W2 A |
| Dec 17 | **Anthropic turned on local computer use** in Cowork and Claude Code on macOS and Windows: connectors → browser → screen; per-app permission that expires (2 h idle, 24 h max). | dd09-W3 A |
| Dec 18 | **Stripe Vault**: agentic payment tokens for Visa and Mastercard; the agent never holds the card number. | dd09-W3 A |
| Dec 14 | **Feedback Bench 1.1** ranks 13 personal agents by real user feedback: Hermes Agent #2 and OpenClaw #4 — self-hosted agents are now mainstream personal agents. | dd09-W1 B |
| Nov 17–20 | **Microsoft Ignite 2026**: agent identities for third-party and local agents, views for **inactive and ownerless agents**, lifecycle policies, "who gets paged when an agent takes an action". | dd09 Part 4 A |
| Dec 7 | **Salesforce Winter '27**: an **Agent Optimizer** that tests an agent while you build it, third-party agent orchestration over A2A, an Integration Agent that learns an app's workflow and replays it deterministically. | dd09 Part 4 A |
| In force | **EU AI Act transparency duties** (Article 50) apply since 2026-08-02; two new prohibitions since 2026-12-02; high-risk duties moved to Dec 2027. | dd09 Part 4 C |
| 2026 H2 | **MCP's 2026-07-28 revision is stateless** (no `initialize`; new `server/discover`; `input_required` results). **Agent Skills joined the Agentic AI Foundation on Oct 22** as a folder format. **ACP has spread beyond code editors** (60 new clients in two months). | dd09-W3 A/C |
| Dec | Competitors no earlier brief tracked: **Instinct, Town, Hark, Wabi, Fo, Poke**, and **Willow Scout**, a governance gateway for personal agents. | dd09-W1 |

**Steady-state reads that still hold:** the unserved position — governed, attributable multi-agent
work for a small team that owns the stack — is still open. Proactivity without governance is
still punished (Grok Bot's November incident). Skills are the portable unit. The name collision
(D-26) still blocks a public launch.

**What is new in the evidence:** for the first time there is structured complaint data per agent
(Feedback Bench, 53 criteria). It says users do not leave over missing features so much as over
**reliability and finish**: usage that vanishes, silent failures, updates that break installs,
setup that becomes a hobby, status updates instead of finished work, reminders about things that
expired weeks ago. Arova's invariants answer several of these; its gaps are mostly in the others.

---

## 2a. BAD — built, but weak (code-verified 2026-12-20)

| # | Problem | Evidence | Severity | Fix |
|---|---|---|---|---|
| B1 | **The two critical paths have no tests.** The action dispatcher and the chat reply path — the code every feature touches — are untested; so are 17 other modules. | (audit) `board-actions.ts` 1,145 lines, `chat-runner.ts` 697, `board-core.ts` 369, `routine-runner.ts` 276, `brief-runner.ts` 261, `board-payload.ts` 252, `auth-sessions.ts` 191: no test file. 19 of 62 `src/lib` modules untested; **0 route-level tests over 18 API routes**; the client has none. The 367 passing tests cover pure modules only. | High | 57 |
| B2 | **Lint is red and outside the gate.** | (audit) 38 errors + 3 warnings, all in `page.tsx` and `AlwaysOn.tsx`. AGENTS.md keeps lint out of the gate. | Medium | 58 |
| B3 | **Migration story is inconsistent.** SQL migrations exist, but every doc and the Dockerfile use schema push. | (audit) `drizzle/0000…0007*.sql` present; README, AGENTS.md, `docs/ALWAYS-ON.md` and `deploy/Dockerfile` say `drizzle-kit push` (Dockerfile uses `--force` behind `DRIZZLE_PUSH=on`); `drizzle/meta` is git-ignored. | Medium | 58 |
| B4 | **The client reloads the whole board every 5 seconds** while anything executes. | (audit) `page.tsx:379` → `load()` → `GET /api/board` (a 200-message / 60-run / 300-step window each time). | Medium | 59 |
| B5 | **One 2,414-line client shell; long threads are not virtualised.** | (audit) `page.tsx` 2,414 lines, `globals.css` 972; spec 06 left virtualised rendering out of scope. The same "one slow, crowded chat" is why users leave Dots and Hermes. | Medium | 59 |
| B6 | **The MCP client is two protocol revisions behind.** | (audit) `src/lib/mcp.ts:114` pins `2025-06-18` and opens with `initialize`; the 2026-07-28 spec removed the handshake and made the protocol stateless. | High | 63 |
| B7 | **Skills are text only.** | (audit) `saved-skills.ts` holds Markdown + frontmatter; no bundled files, version history or provenance — the standard, Grok Bot and Hermes all ship these. | Medium | 81 |
| B8 | **Memory is keyword-only**; no semantic recall, entity links or background consolidation. | (audit) trigram hybrid recall only; three of four leading memory systems run a "dream" pass (dd09-W6). | Medium | 74 |
| B9 | **No spans, no OpenTelemetry export.** | (audit) observability is events + run steps + tool calls. | Medium | 64 |
| B10 | **Chat replies have no run row**, so their cost is never stamped. | (spec 46, its own note) | Medium | 65 |
| B11 | **No per-seat spend or call cap.** Budget is per workspace, per provider, per day; seats have an output-token budget only. | (audit) no budget column in the schema | Medium | 72 |
| B12 | **Windows sandbox is not settled.** `local-os` fails closed in an RDP session and a successful command is "still unverified on this host"; WSL works but is not the documented default. | (spec 19; `.env.example` lists both providers with no per-OS default). The newer runtime, 0.0.84 (2026-12-18), calls Windows "Alpha" with a bundled helper — try it first (Part 4) | Medium | 62 |
| B13 | **No Content-Security-Policy** (frame denial and referrer policy are set); CSRF is mentioned once in the tree. | (audit) `next.config.ts` headers | Medium | 58 |
| B14 | **The health endpoint is shallow.** | (audit) `/api/health` is 13 lines; no worker, queue, sandbox or provider readiness. | Low | 64 |
| B15 | **No dark mode, one keyboard shortcut, no command palette, no cross-thread search action.** | (audit) counts in `src/app` | Low | 76, 83 |
| B16 | **Teams and Telegram adapters were verified against published payload shapes, not live.** | (spec 49) | Low | — |
| B17 | **Orphan file `u.local.cjs` at the repo root** (issue 19, still present). | (audit) | Low | 58 |
| B18 | **Package manager is now bun, everything still says npm.** `bun.lock` untracked, `package-lock.json` still tracked, Dockerfile/docs/CI assume npm. | (audit, changed 2026-12-20) | Low | 58 |
| B19 | **Open issues carried since October** in `context/current-issues.md`: routine "missed" status not implemented (02), `MODEL_MAX_TOKENS` naming (04), reasoning persisted verbatim (05), seed script never run (07), test-runner warning (12). | (issues file) | Low | 58 |
| B20 | **Side-effect idempotency for retried jobs is not evident.** Enqueue is idempotent; whether a job retried after a mid-run failure repeats its channel post or write is not guarded in the code read. | (audit; verify) | Medium | 78 |

---

## 2b. MISSING — judged against the market

Grouped by the areas users actually score agents on (Feedback Bench's nine areas, dd09-W1).
"Arova today" is the verified starting point; the last column is the proposed spec.

### Getting access and set up
| # | Gap | Who has it | Arova today | Size | Spec |
|---|---|---|---|---|---|
| M1 | **One-command install and a first-run wizard** (model key → provider check → first seat → first routine) | Hermes and OpenClaw one-liners + onboarding; OpenBot's live-preview setup | clone, env, Postgres, schema push | M | 68 |
| M2 | Desktop app; better-than-PWA phone client | Hermes Desktop, OpenClaw apps, Orca | web + PWA | L | later |

### Connecting accounts, sites and devices
| # | Gap | Who has it | Arova today | Size | Spec |
|---|---|---|---|---|---|
| M3 | **A real browser a person can watch and take over** | every personal agent; Anthropic local computer use (Dec 17) | refuses by design | L | 62 |
| M4 | OAuth app connectors (mail, calendar, drive) | Duet 6,000+, Dots 4,000+, Muse, Town 50+ | MCP-first only | XL | decision 87 |
| M5 | More front-ends: **Discord first**, WhatsApp through the official API only, then Signal and SMS; plus an ntfy topic channel | OpenClaw 20+, Hermes 6, Instinct, Muse; ntfy | Slack, Teams, Telegram, email, webhook | M each | 75 |
| M6 | **Seat outbound email identity**: own address, follow threads, CC the owner, email third parties with pre-approval | Dots (Dec 8–15), Town, Cue, Instinct | inbound inboxes only (spec 55) | M | 73 |
| M7 | **Artifacts out**: decks, spreadsheets, documents as files a person can open | Duet ("research briefs, financial models, slide decks, dashboards"); the operator's top daily use | attachments in, nothing structured out | M/L | 69 |
| M8 | Device nodes (phone camera, screen, local actions) | OpenClaw nodes | none | XL | later |
| M50 | **Teach by demonstration → a deterministic routine**: record a browser flow once, replay it governed | Salesforce Integration Agent (Winter '27); Grok Bot "routine learned from one demo" | routines are prompts on a schedule | research | 90 |

### Talking to it
| # | Gap | Who has it | Arova today | Size | Spec |
|---|---|---|---|---|---|
| M9 | Modern voice: current transcription endpoints, read aloud, live calls | everyone; `gpt-4o-transcribe` is now deprecated | Whisper-shape dictation only | S → L | 82 |
| M10 | **Live activity indicator** (thinking / working / paused for your input), inline confirmations, link cards with PR and CI status, reactions | Gemini, Grok Bot, Orca | run steps; toasts | S/M | 83 |
| M11 | Command palette, find-in-chat, dark mode, keyboard shortcuts | Grok Bot | one shortcut; no dark mode | S/M | 83 |
| M12 | **A threads view across orgs with a Done state**, and a task board for agent work | Orca Threads view, Vibe Kanban, Conductor | per-seat threads only | M | 80 |

### Getting tasks done
| # | Gap | Who has it | Arova today | Size | Spec |
|---|---|---|---|---|---|
| M13 | **A per-run "what loaded" report** and a verify-before-done step | OpenBot `parts-not-loaded`; Hermes users: "it didn't verify its own work" | honest status, but no loaded-parts record | S/M | 65 |
| M14 | Tool calls folded into a compact summary; long tool outputs stored, not inlined | Goose (open asks), OpenClaw compaction bug | full transcripts in steps | S/M | 77 |
| M15 | **Code Mode** (tools called from generated code), routine run-to-run continuity, a harness per model family | Grok Bot Dec 15/18, browser-use 1.0, OpenBot v1.3.0 | discrete tool calls; one harness | research | 79 |
| M16 | Routine "missed" status (issue 02); cron expressions and per-minute precision (spec 08 left them out) | Town, Hermes natural-language schedules | fire-on-next-tick; no missed status | S / later | 58 / later |

### Running on its own
| # | Gap | Who has it | Arova today | Size | Spec |
|---|---|---|---|---|---|
| M17 | **"Waiting on me" triage and notification hygiene**: escalate only on exceptions, expire stale items, quiet hours | Duet's reminder complaint; Gemini "quiet unless worth it"; operators want exception-only escalation | attention items + digest + push; no triage view, no expiry | M | 61 |
| M18 | **Digest v2**: urgent vs can-wait, plain-language control of what is watched, drafts prepared; a catch-up review with approve-next-steps | Gemini, Duet, Muse ("review what Muse got done and approve next steps in one place") | model-free digest | M | 71 |
| M19 | **A stock template library** (morning briefing, inbox triage, weekly report…) | Town ("removes the blank page"), Hermes, Muse | team-shape roster only | M | 70 |
| M20 | Ephemeral subagents with their own model and budget | Hermes, Town helper subagents | seats only | M | later |
| M21 | **Memory v3**: semantic recall, background consolidation proposals, entity links, a per-person profile | Mem0, Letta, Supermemory; Town "learns your voice"; Cue "Memory and Dream" | keyword/trigram; reviewable notes | M/L | 74 |
| M22 | **Exactly-once side effects and resumable work** after a restart | OpenClaw Dec; Grok Bot "never pays twice" | idempotent enqueue only | M | 78 |
| M23 | Cross-thread search with a summarised "what were we waiting on?" | Hermes FTS5 session search, Grok "Find in chat" | none found | M | 76 |
| M44 | **Seat checkpoint and rollback**: files, memory, skills and config at a named point; restore branches, never destroys | Reddit: "the most concrete missing feature" named by people leaving OpenClaw | config is versioned (spec 41); the sandbox workspace has no snapshots | M | 78 |
| M45 | **A repetition guard**: the same action N times pauses the run and raises attention | Reddit on OpenClaw: "constantly thinking but never doing"; an agent that kept pushing builds | a step budget only | S | 65 |
| M46 | **A correction becomes memory**: "don't do X" in chat is proposed as a reviewable note by default | Reddit on Hermes: agents that override instructions across sessions | memory proposals are per-seat opt-in (spec 48) | S/M | 74 |
| M47 | **Seat optimizer**: "test this seat now" with generated conversations while you configure it | Salesforce Agent Optimizer (Winter '27) | evals exist only as separate tasks and suites | M | 89 |

### Staying in control
| # | Gap | Who has it | Arova today | Size | Spec |
|---|---|---|---|---|---|
| M24 | **Autonomy levels per seat** (Observe / Advise / Act with approval / Act) and **per-tool run modes** (free / only in a session I started / ask every time) | Gartner's proportional governance; Willow Scout; Anthropic per-app permission; Town per-tool rules | permission modes plan/build + policy gateway | M | 60 |
| M25 | **Approvals that expire** (idle and absolute) and per-site permission | Anthropic (2 h idle / 24 h max) | single-use tokens, no expiry window | S | 60 |
| M26 | Rules in plain language, applied live | Dots Custom Rules; Grok Bot live rules; Gemini "tell it and it adjusts" | capability grants | M | 60 |
| M27 | Admin switches per capability class; organisation policy that overrides workspace settings | Grok Bot Enterprise ("Managed by your organization") | roles only | S/M | 66 |
| M28 | **Seat identity and grant governance**: inventory, sponsor, time-bound grants, access review, block a seat | Microsoft Entra Agent ID; CSA | read-only registry | M | 66 |
| M29 | An independent reviewer seat that countersigns risky outbound actions | Muse Sentinel | approvals are human-only | S/M | 60 |
| M30 | Graduated autonomy earned by track record | (my judgement: Dagny's trust ladder + Gartner levels) | — | research | later |
| M48 | **Inactive and ownerless seats**, a seat lifecycle policy, "who gets paged" per seat, an exportable agent inventory | Entra Agent ID (Ignite 2026); the EU AI Act "AI asset inventory" | read-only registry | S/M | 66 |

### Trusting it with data and safety
| # | Gap | Who has it | Arova today | Size | Spec |
|---|---|---|---|---|---|
| M31 | **Prompt-injection shield** for fetched, MCP and email content | Willow Scout; MCPJacking (155 hijacked registry servers); Instinct's launch-week incident | SSRF policy only | M | 67 |
| M32 | **Masking**: PII and secrets hidden before the prompt; secrets and one-time codes caught on the way out | Willow Scout; Grok Bot's security-key prompt; OpenClaw snapshot masking | vault for stored credentials only | M | 67 |
| M33 | **Connector trust**: pinned origin, drift and rug-pull detection, Discover → Describe → Dispatch servers, egress allow-list | MCPJacking; Salesforce MCP Server; OpenClaw's egress-firewall ask | registry with health | M | 63 |
| M34 | A workspace safety score with one-click fixes | Willow Scout | — | S/M | 67 |
| M35 | Payments as a governed class (blocked by default) | Stripe Vault, Duet, Muse, Dots, Cue | none | decision | 86 |
| M36 | Skills that carry files, with version history, rollback, review and provenance | Agent Skills standard, Grok Bot, Hermes, ClawHub | text only (B7) | M | 81 |
| M49 | **AI disclosure on messages a seat sends for you** | EU AI Act Article 50 (in force 2026-08-02) | none | S | 73 |

### Paying, observing, operating
| # | Gap | Who has it | Arova today | Size | Spec |
|---|---|---|---|---|---|
| M37 | **Trace view with spans and OpenTelemetry export**; resource health | Foundry, Langfuse, Phoenix; OpenClaw Systems page | events + steps (B9, B14) | M | 64 |
| M38 | **Usage clarity**: per-seat caps, a forecast, a token-efficiency view, request-more-usage | Grok Bot usage cards; the #1 complaint about Grok Bot and Duet | per-workspace budget (B11) | S/M | 72 |
| M39 | Provider fallback; gateway providers (LiteLLM/OpenRouter as one endpoint), automatic pricing, prompt-caching passthrough | Grok Bot model fallback; LiteLLM | model-level fallback | S/M | 72 |

### Interop and reach (strategic)
| # | Gap | Who has it | Arova today | Size | Spec |
|---|---|---|---|---|---|
| M40 | **Expose seats as an MCP server / ACP agent** so other assistants can delegate to Arova; import skills from marketplaces | operators already hack this over Slack (Dagny); Salesforce MCP pattern; ACP growth | — | M | 81 |
| M41 | Cross-owner agent collaboration (pairing, invite links, scoped sharing) — **revisits non-goal D-15.3** | Instinct Trusted Network, Town, OpenClaw invite links, Hermes cross-gateway | federation refused | L | 85 |
| M42 | Execution backends (Docker, SSH, cloud sandboxes); bring-your-own-computer | Hermes six backends; Grok Bot Tailscale hosts | local OS + WSL | L | 84 |
| M43 | A hosted relay for phone pairing and push — the cohort's paid layer | OpenBot Cloud, Orca relay | none | decision | 88 |

---

## 3. The new spec list

Numbering continues the main line (01–56 exist). The first twelve carry the repo's format:
problem, scope, acceptance. The rest are one-paragraph entries until they are picked up.

### Spec 57 — Test the two critical paths (repair)
**Problem.** The action dispatcher (1,145 lines) and the chat reply path (697 lines) have no
automated test. Every spec below touches them; today each one is verified by hand.
**Scope.** A route-level harness over a disposable database (the project already bootstraps its
own Postgres): one test per action family in `board-actions.ts` (seat, routine, approval, memory,
channel, trigger, eval, governance) asserting status, side rows and audit events; the streaming
and unary paths driven through `chat-runner.ts` against the scripted model
(`scripts/mock-model.cjs`) — refusal, approval, consult, stop; a browser-harness assertion for
the golden chat path.
**Acceptance.** A deliberately broken action fails the suite; the golden path is asserted, not
eyeballed; coverage of both files is reported by the gate.

### Spec 58 — Engineering hygiene (repair)
**Problem.** Lint is red and outside the gate; migrations are documented one way and shipped
another; the package manager changed to bun today and nothing says so.
**Scope.** Fix lint and add it to the gate; make `drizzle-kit migrate` the documented path and
remove `push --force` from the Dockerfile; commit `bun.lock`, drop `package-lock.json`, and
rewrite README, AGENTS.md, `docs/ALWAYS-ON.md`, the Dockerfile and CI for bun; set a
Content-Security-Policy; remove `u.local.cjs`; close issues 02, 04 and 12 (routine "missed"
status included).
**Acceptance.** `bun run lint`, `bun run typecheck`, `bun run test` and `bun run build` are one
green gate; a fresh machine installs from the docs alone; the CSP does not break the stream.

### Spec 59 — A shell that splits, a thread that stays fast (repair)
**Problem.** One 2,414-line client, a 5-second whole-board reload during execution, and no
virtualised list — the "slow, crowded chat" that makes people leave Dots and Hermes.
**Scope.** Split `page.tsx` into feature components; replace the poll with streamed board deltas
(the reply stream already exists); virtualise the message list; every existing view stays
reachable (invariant).
**Acceptance.** A 2,000-message thread scrolls at frame rate; during a run the client receives
deltas, not the board; no screen changes.

### Spec 60 — Autonomy levels, run modes and approvals that expire
**Problem.** Gartner expects 40% of enterprises to demote or decommission agents by 2027 over
governance gaps, and prescribes governance proportional to autonomy. The market has settled the
vocabulary — autonomy levels, per-tool run modes, approvals that expire, rules in plain
language. Arova has the enforcement (policy gateway, approval tokens, denial breaker) but not
the model a buyer recognises.
**Scope.** Per seat, an autonomy level (Observe / Advise / Act with approval / Act) that sets
defaults; per tool, connector or scope, a run mode (free / only in a session I started / ask
every time); approvals carry an idle and an absolute expiry (default 2 h and 24 h); plain-language
rules compiled into policy rows, with the compiled result shown and reviewable; an optional
reviewer seat that must countersign outbound actions above a risk class.
**Acceptance.** Changing a level changes what the gateway refuses, and the refusal names the
level; an expired approval is refused and re-asked; a plain-language rule shows its compiled
policy; every decision is an audit event.

### Spec 61 — "Waiting on me" and notification hygiene
**Problem.** Operators want an agent that comes back only on an exception or when a human is
needed. Duet is being left over reminders about tasks that expired two weeks ago; people track
"whether I'm waiting on Claude or Claude's waiting on me" by hand.
**Scope.** A cross-thread triage surface — waiting on you (approvals, questions, stalled runs),
in progress, done; attention items gain an expiry and a stale sweep; an escalation policy per
seat (only on exception / on completion / always); quiet hours and per-channel notification
preferences; the digest lists only live items.
**Acceptance.** A stale item never reaches a push or the digest; the triage count is right across
orgs; each notification names the item and the one action that clears it.

### Spec 62 — Browser provider
**Problem.** Every competitor's agent has a browser a person can watch; Arova's sandbox refuses
by design. The provider contract already carries the flags.
**Scope.** A browser provider behind the existing `SandboxProvider` contract, built on
Playwright/CDP (Chromium in WSL2 or Docker, or native Windows): accessibility and DOM-text
snapshots plus screenshots to the model, CDP input, `Page.startScreencast` as the `stream()` URL,
live view plus input passthrough as takeover. Routing follows Anthropic's "most precise tool
first": connector → browser. Per-site permission with expiry (spec 60); output caps; the SSRF
policy applies; every navigation is a step; stop-means-stop applies mid-navigation. The Anthropic
runtime has no display API (checked at v0.0.84, published 2026-12-18), so this is a new provider,
not a flag on the existing one. On Windows, WSL becomes the documented sandbox default and the
runtime is tried at 0.0.84 first (closes B12). Step up to E2B Desktop/Embed only if
isolation between seats becomes a requirement (my judgement: the two small "agent desktop"
projects found are references, not dependencies — 3 and 0 stars).
**Acceptance.** A seat completes a task on a test page while a person watches and can take over;
a denied site is refused with the rule; stopping mid-navigation leaves no page running;
snapshots never contain form values.

### Spec 63 — MCP catch-up and connector trust
**Problem.** The client speaks a two-revision-old protocol; the official registry (still in
preview — no general-availability announcement found) has carried hijackable servers; enterprise
servers use Discover → Describe → Dispatch.
**Scope.** Speak 2025-11-25 and 2026-07-28 (stateless requests, `server/discover`, `resultType`,
`input_required`, the tasks extension, `subscriptions/listen`); per connector, a pinned origin,
tool-list and description hashes, a drift or rug-pull warning before the next call,
Discover → Describe → Dispatch support, and an egress allow-list.
**Acceptance.** Discovery and calls succeed against a server speaking the new revision (the mock
MCP gains a mode); a changed tool description pauses the connector with the diff shown; an
unpinned origin is never silently re-resolved.

### Spec 64 — Traces, export and resource health
**Problem.** Tracing by default is expected; Arova's steps never leave the box, and the cohort's
worst failures are resource failures — leaks, WAL growth, broken restarts.
**Scope.** A span per model call, tool call, retrieval and sandbox command (latency, tokens,
cost, status); OpenTelemetry export (OTLP) to any collector — Langfuse (MIT core), Phoenix (Elastic License),
App Insights; LangSmith self-hosting is an Enterprise add-on — using the GenAI span names
(`invoke_agent.internal` for a run, `client.inference` for a model call, `execute_tool`,
`retrieval`, `memory.client`), all still at Development status;
a 90-day trace view; `/api/health` reports worker, queue depth, dead letters, sandbox readiness
and provider configuration; process memory, CPU and database size on the Always-on panel.
**Acceptance.** A run's spans render in Langfuse or Phoenix with cost; health names what is not
ready; a collector outage never affects a run.

### Spec 65 — Run honesty: what loaded, self-check, repetition guard, chat cost
**Problem.** OpenBot reports which parts of a bot failed to load; Hermes users complain "it
didn't verify its own work"; Arova's chat turns carry no run row, so their cost is never stamped.
**Scope.** Per run, a loaded-parts record (instructions, memory, skills, connectors, sandbox,
provider) with failed and slow flags in the run header; an optional, bounded, budget-counted
self-check before a run reports success; a repetition guard — the same call with the same
arguments N times in one run pauses the run and raises attention; a lightweight run or usage row
for chat replies so
spec 46 covers chat; the board's deployment answer lists what this instance has not set up and
who can set it up.
**Acceptance.** A seat whose skill failed to load says so on the run; a failed self-check keeps
the run from reporting complete; the usage dashboard reconciles with chat turns.

### Spec 66 — Seat identity and grant governance
**Problem.** Buyers govern agents as identities: inventory, sponsor, time-bound access, review,
block. Arova's registry is a read-only list.
**Scope.** Each seat carries an identity record — blueprint (team or organisation → seat, a
parent-child relation) and sponsor (owner or operator); grants listed per seat with granted-by,
scope and expiry; an access-review surface; a block-seat switch that refuses every run and tool
call with the reason; admin switches per capability class (shell, browser, outbound email,
payments, voice); organisation policy rows that override workspace settings and display as
managed. Inactive and ownerless seats are listed with a lifecycle policy (archive after N idle
days); each seat names who gets paged; the registry exports as an agent inventory — every model,
agent and tool — which is what EU AI Act guidance asks teams to keep.
**Acceptance.** A blocked seat cannot run or call a tool; an expired grant is refused; the
registry shows every grant and its age; a policy row wins over the workspace setting.

### Spec 67 — Guardrails: injection shield, masking, safety score
**Problem.** Fetched pages, MCP results and inbound email are untrusted input; MCPJacking and
Instinct's launch week show the risk. Willow Scout sells exactly this as a product.
**Scope.** Untrusted content is delimited and labelled as data in prompts; outbound checks (an
allow-list, plus secret, one-time-code and password detection before any send or post); PII and
secret masking before the prompt, recorded in the audit; a per-workspace safety score computed
from real settings (sign-in on? sandbox provider? egress allow-list? default autonomy?
connectors pinned?) where each point names its one-click fix.
**Acceptance.** An instruction inside fetched content cannot change a run's grants; a pasted API
key never reaches the model; every score point names the setting and its fix.

### Spec 68 — One-command install and a first-run wizard
**Problem.** Self-hosted agents lose their users here: "installs never finished", "setup turned
into a hobby". Arova needs clone, env, Postgres and a schema push before anything works.
**Scope.** A Docker Compose file (or one script) that brings up Postgres, the app and the worker,
runs migrations and prints the URL; a first-run wizard — model key, provider check, first seat,
first routine, a test message — that ends in a working workspace.
**Acceptance.** A person with Docker and a model key reaches a seat that has answered once, with
no document open; the wizard's provider check is the app's own board payload, not a new code path.

### One-paragraph entries (until picked up)

**Spec 69 — Artifacts out.** Seats produce files (Markdown, docx, xlsx, pptx, pdf) from the
sandbox into a per-workspace artifact store — preview, download, version, attach to channel
posts, a retention rule. *How (Part 4):* the seat writes the file from code in its sandbox —
`docx.js`, `PptxGenJS`, `ExcelJS` on the Node side, or `python-docx`, `openpyxl`, `python-pptx`
where Python exists — renders a preview with LibreOffice headless, verifies by re-parsing, and
stores a provenance sidecar (run, seat, hash). Converting untrusted files needs strong isolation
— the same caution applies to Arova's existing upload parsing (spec 42). *Who:* Duet; the operator's top daily use. *Acceptance:* a run can hand
back a deck a person opens. (M7)

**Spec 70 — Template library.** Stock routines (morning briefing, inbox triage, weekly report,
watch a page), seat archetypes and starter skills as real rows, importable in the workspace
export format. *Who:* Town, Hermes, Muse. *Acceptance:* passes spec 43's no-lies test — every
template creates something that runs. (M19)

**Spec 71 — Digest v2 and catch-up review.** Urgent versus can-wait; plain-language control of
what is watched; optional drafts prepared for review; "what got done while you were away, approve
the next steps in one place". The model-free digest stays the default. *Who:* Gemini, Duet,
Muse. (M18)

**Spec 72 — Usage clarity.** Per-seat spend and call caps, a forecast ("about N runs left"), a
token-efficiency view (consult hops, rereads, unrequested work), request-more-usage to the
owner; gateway providers (LiteLLM, OpenRouter) documented as one endpoint with automatic pricing
import and prompt-caching passthrough; per-seat model fallback. *Who:* Grok Bot usage cards;
Feedback Bench `token_efficiency`. (M38, M39, B11)

**Spec 73 — Seat outbound email identity.** A seat sends from its own address, follows a thread,
CCs the owner by default, and emails third parties only for pre-approved recipients and content; every outbound message states that
an AI assistant sent it on the owner's behalf (EU AI Act Article 50, in force 2026-08-02).
*Who:* Dots (Dec 8–15), Town, Cue. (M6)

**Spec 74 — Memory v3.** Semantic recall (pgvector) alongside the trigram index; background
consolidation that lands as proposals in the existing review surface ("dream"); entity links; a
per-person profile (voice, preferences). Nothing is written without review — unchanged. A correction in chat ("don't do X") is proposed
as a note by default. *How (Part 4):* the Docker install ships a `pgvector` image; where the
extension cannot be installed, embeddings are stored as arrays and ranked in SQL or in memory;
embeddings come from any OpenAI-compatible `/v1/embeddings` endpoint, configured like a model
provider, or from a local model.
*Who:* Mem0, Letta, Supermemory; Town; Cue. (M21, B8)

**Spec 75 — Discord and WhatsApp adapters**, then Signal, SMS and an ntfy topic channel, each
verified against a scripted mock the way Slack was. *Constraints (Part 4):* Discord has an
official, free bot API. WhatsApp's official Cloud API needs a verified Meta business, a dedicated
number and pre-approved templates, and allows free-form replies only inside a 24-hour window; the
unofficial libraries break WhatsApp's terms and numbers get banned, so they are never the
default. *Who:* OpenClaw, Hermes, Instinct, Muse. (M5)

**Spec 76 — Cross-thread search.** Full-text search across threads, memories and runs, with a
summarised "what were we waiting on?" answer. *Who:* Hermes FTS5 session search; Grok
"Find in chat". (M23, B15)

**Spec 77 — Tool-call folding and a tool-output store.** A compact summary per turn; long
outputs stored and linked instead of inlined. *Who:* Goose (open asks), OpenClaw. (M14)

**Spec 78 — Exactly-once side effects, checkpoints and resumable work.** Idempotency keys on
channel posts and writes; a job resumed after a restart checks whether its side effect already
happened; partly finished browser runs can be sent back to finish; **a seat checkpoint** — its
sandbox files, memory, skills and config at a named point — with a restore that branches instead
of destroying (Reddit: "the most concrete missing feature" named by people leaving OpenClaw). *Who:* OpenClaw (Dec), Grok Bot.
(M22, B20)

**Spec 79 — Code Mode, routine continuity, per-model harness (research first).** Tools called
from generated code for token efficiency — Cloudflare's "Code Mode", Anthropic's "programmatic
tool calling"; published benchmarks put the break-even near 16 tools and show worse reliability
on single lookups, so it stays conditional; a routine re-run within a short window continues from
its last run; a prompt harness per model family. *Who:* Grok Bot, browser-use 1.0, OpenBot
v1.3.0. (M15)

**Spec 80 — Threads view and task board.** Every conversation across organisations in one list
with a Done state; a board for agent work with assignee and state. *Who:* Orca, Vibe Kanban,
Conductor. (M12)

**Spec 81 — Skills v2, and Arova as an MCP server.** Skills carry files with version history,
rollback, review before activation and provenance; import from ClawHub and agentskills. Other
assistants (Dots, Duet, Grok Bot, Claude Code) can delegate to Arova seats and read Arova skills.
Agentforce already orchestrates third-party agents over A2A and acts as a subagent under external
orchestrators — the shape Arova could offer.
*Who:* Agent Skills standard, Grok Bot, Hermes; ACP growth; Salesforce's MCP pattern. (M36, M40,
B7)

**Spec 82 — Voice, modernised.** A transcription provider abstraction beyond the Whisper shape
(OpenAI live transcription at $0.017/min, Deepgram, and Groq's Whisper at $0.04 an hour through
the same OpenAI-compatible shape Arova already speaks — a configuration matter today); read aloud; then a live call surface.
*Who:* OpenAI (`gpt-4o-transcribe` is deprecated), Grok Bot, Cue. (M9)

**Spec 83 — Polish pack.** Live activity indicator, inline confirmations where you clicked, link
cards with PR and CI status, reactions, command palette, find-in-chat, dark mode, keyboard
shortcuts. *Who:* Gemini, Grok Bot, Orca. (M10, M11, B15)

**Spec 84 — Execution backends.** Docker, SSH and cloud sandbox providers behind the existing
contract; bring-your-own-computer. *Who:* Hermes (six backends), Grok Bot (Tailscale hosts).
(M42)

**Spec 85 — Decision: cross-owner collaboration.** Pairing, invite links and scoped sharing
between Arova instances. This revisits non-goal D-15.3. *Who:* Instinct Trusted Network, Town,
OpenClaw invite links, Hermes "Bots collaborate across gateways". (M41)

**Spec 86 — Decision: payments as a governed class.** Blocked by default; when enabled, Stripe
Vault agentic tokens, a per-seat limit, and an approval on every purchase. *Who:* Stripe Vault
(Dec 18), Duet, Muse. (M35)

**Spec 87 — Decision: OAuth connectors.** An auth broker versus staying MCP-first. *Options
(Part 4):* OpenConnector publishes its gateway and runs from Docker; Nango is source-available
(Elastic License) with a limited free self-host; Composio's gateway is closed and self-hosts only
by enterprise deal; Pipedream is hosted only. *Who:* every hosted competitor. (M4)

**Spec 88 — Decision: hosted relay.** A relay for phone pairing and push — the cohort's paid
layer; this is D-30 restated with evidence. *Who:* OpenBot Cloud, Orca relay. (M43)

**Spec 89 — Seat optimizer.** "Test this seat now" in the seat editor: a few generated,
realistic conversations run against the configured or scripted model; what breaks is shown, a fix
is proposed and re-tested. A deterministic first cousin of the eval suites. *Who:* Salesforce
Agent Optimizer (Winter '27). (M47)

**Spec 90 — Teach by demonstration (research).** Record a browser flow once; replay it as a
deterministic, governed routine instead of a prompt. *Who:* Salesforce Integration Agent, Grok
Bot's "routine learned from one demo". Depends on spec 62. (M50)

---

## 4. Priority order

Ranked by market value × buildable here × protects the core promise (my judgement).

1. **57, 58, 59 — fix what is bad first.** Everything below lands on untested critical paths.
2. **60 Autonomy model** — the buyer's vocabulary over enforcement Arova already has; the
   clearest expression of the product's positioning.
3. **61 Waiting on me** — the complaint class with the most evidence behind it.
4. **62 Browser provider** — the last substrate gap and the one every competitor has.
5. **63 MCP catch-up** — a live compatibility risk, plus connector trust.
6. **64 Traces and health**, **65 Run honesty** — convert "honest by design" into observable.
7. **66 Identity and grants**, **67 Guardrails** — what "governed" means to a buyer in 2026.
8. **68 Install and wizard**, **70 Templates** — the gate for anyone who is not the owner.
9. **69 Artifacts**, **71 Digest v2**, **72 Usage clarity**, **73 Email identity**, **89 Seat
   optimizer**.
10. **74 Memory v3**, **75 WhatsApp and Discord**, **76 Search**, **77 Folding**, **78 Exactly-once**.
11. **79–84** and **90** research and reach; **85–88** decisions.

---

## 5. Decisions only the owner can make

1. **Name (D-26)** — still blocks any public launch.
2. **Hosted or not (D-30)** — now with evidence: the cohort's paid layer is a relay for phone
   pairing and push (spec 88).
3. **Cross-owner collaboration** — lift non-goal D-15.3 in a scoped, invite-only form? (spec 85)
4. **Payments** — a governed class, or a stated non-goal? (spec 86)
5. **OAuth connectors** — a broker, or MCP-only for now? Only OpenConnector and Nango can be
   self-hosted from public source (spec 87).
6. **Credentials the build already waits on:** model key, OIDC issuer, search endpoint, VAPID
   keys, `CRON_SECRET`, a transcription endpoint.
7. **Bun** — commit `bun.lock` and drop `package-lock.json`? (asked on 2026-12-20, unanswered)
8. **WhatsApp** — the official Cloud API only (a verified Meta business, per-message fees, a
   24-hour reply window), or leave it out? The unofficial libraries are not an option for a
   product whose rule is honesty (spec 75).

---

## 6. Non-goals re-affirmed — and two to revisit

**Re-affirm:** a workflow canvas; a frontier model; consumer shopping, tickets and 3D viewers;
avatars; default-on data sharing; training on user data by default; default-on computer use.

**Revisit:**
- **Cross-workspace federation (D-15.3).** Four competitors now ship a scoped form of it
  (spec 85). The hermeticity invariant can survive if collaboration is explicit, paired and
  per-object.
- **Model-initiated writes in chat.** The tool loop is read-only by design. With spec 60's
  autonomy levels it can stay off by default and still become expressible.

---

## 7. What not to copy

Each line is a documented reason users left a competitor (dd09-W1, Feedback Bench):

- Status updates instead of finished work; unfinished work marked complete.
- One endless chat for everything.
- Alerts that never fire; an agent that silently stops with no error.
- Reminders about items that expired weeks ago; notifications users turn off.
- Usage that disappears without explanation; usage that rises while nothing changed.
- Updates that break working installs; setup that becomes a hobby.
- "Ask an admin to turn on a feature no admin can turn on."
- Guardrails that stop ordinary work without saying why.
- Anything risky on by default: computer use, data sharing, training on user data.

---

## 8. Sources

All sources, with dates and tiers, are in `market-deep-dives/09-december-research-2026-12-20.md`.
The load-bearing ones:

- Feedback Bench 1.1 — https://feedbackbench.com/llms.txt (built 2026-12-14)
- Willow — Personal AI Agents Compared (2026-12-09) — https://withwillow.ai/blog/personal-ai-agents-compared-instinct-grok-bot-muse-dots-claude-duet-and-town
- Dagny — How I rank the five personal AI assistants (2026-12-14) — https://www.dagnyai.com/blog/how-i-rank-the-five-personal-ai-assistants-i-use
- Anthropic — Claude Duet is out of research preview (2026-12-10) — https://claude.com/changelog/claude-duet-out-of-research-preview
- Anthropic — Let Claude use your computer in Cowork (updated 2026-12-17) — https://support.claude.com/en/articles/14128542-let-claude-use-your-computer-in-cowork
- Google — The new proactive Gemini agent (2026-12-14) — https://blog.google/innovation-and-ai/products/gemini-app/new-gemini-agent/
- OpenAI — ChatGPT release notes (Dec 2–17, 2026) — https://help.openai.com/en/articles/6825453-chatgpt-release-notes
- xAI — Grok Bot changelog (through 2026-12-18) — https://grok.com/product/bot/changelog
- MCP specification changelog 2026-07-28 — https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/changelog.mdx
- AAIF — Agent Skills as a bridge (2026-12-16) — https://aaif.io/blog/agent-skills-as-a-bridge-we-can-ship-while-agent-standards-mature
- Air Security — MCPJacking (2026-08-27) — https://www.air.security/blog-posts/mcpjacking
- Gartner — Uniform governance will lead to agent failure (2026-05-26) — https://www.gartner.com/en/newsroom/press-releases/2026-05-26-gartner-says-applying-uniform-governance-across-ai-agents-will-lead-to-enterprise-ai-agent-failure
- Microsoft — What is Entra Agent ID (2026-11-17) — https://learn.microsoft.com/en-us/entra/agent-id/what-is-microsoft-entra-agent-id
- Stripe Vault (2026-12-18) — https://stripe.com/blog/introducing-stripe-vault
- OpenBot v1.3.0 (2026-12-19) — https://github.com/CopilotKit/OpenBot/releases/tag/v1.3.0
- Microsoft — What's new in Entra Agent ID (Ignite 2026) — https://learn.microsoft.com/en-us/entra/agent-id/whats-new-agent-id
- OpenTelemetry — GenAI semantic conventions registry — https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/registry/README.md
- Cloudflare — Code Mode — https://blog.cloudflare.com/code-mode
- Salesforce — Winter '27 highlights (Agentforce, Slack) — https://trailhead.salesforce.com/content/learn/modules/winter-27-release-highlights/see-whats-new-slack-agentforce-agentforce-operations-and-sales
- AgentCore vs Gemini Enterprise Agent Platform — https://gilferolino.com/field-notes/agentcore-vs-gemini-agent-platform
- OOMOL — OpenConnector, Composio, Nango and Pipedream compared — https://oomol.com/blog/openconnector-comparison/
- Prior briefs on this tree: `market-gaps-2026-11-23.md`, `market-deep-dives/01–08`.
