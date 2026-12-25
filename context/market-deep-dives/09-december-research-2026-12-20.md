# Deep dive 09 — December research: personal agents, the self-hosted cohort, standards and substrate (researched 2026-12-20)

Full-web research pass (Exa search via agent-reach, Jina reader, GitHub CLI, vendor primary pages),
answering the owner's ask: *what can Arova still implement, judged against similar products — and
what is missing or bad?* It continues `08-november-research-r3code-orca.md` and feeds
`market-gaps-2026-12-20.md` (the backlog). Every product claim carries a source URL and, where
available, a publish date; sources are tagged **A** vendor/primary, **B** research or benchmark,
**C** press/blog/hands-on. `[GAP: …]` marks a feature Arova did not have when this was written
(checked against the tree the same day). "Arova today" lines were verified by reading the code.

This file has four parts, each written as the research happened:

1. **W1 — Personal always-on agents** (Instinct, Grok Bot, Muse, Dots, Claude Duet, Town, Cue,
   Google's Gemini agent, Apple/Amazon/Microsoft) plus Willow Scout, the Feedback Bench 1.1
   user-satisfaction rubric (53 criteria, 9 areas) and per-agent complaint data.
2. **W2 — Self-hosted / open-source agents** (OpenClaw, Hermes Agent, OpenBot, Goose) with repo
   stats and the most-discussed / most-upvoted open issues on 2026-12-20.
3. **W3–W6 — Standards and substrate** (MCP, Agent Skills, ACP/A2A, computer use and self-hostable
   browser options, voice, observability, payments, agent identity), enterprise expectations
   (Gartner, Microsoft, Salesforce), control-plane UX patterns, and capability vendors.
4. **Completion pass (2026-12-21)** — closes most of Part 3's "Unknowns", makes the thin specs
   concrete (artifacts, semantic memory, WhatsApp, Code Mode, brokers, push, evals, document
   parsing, regulation, enterprise platforms), and adds what Reddit users of the cohort say.

Limits of this pass: nothing was run hands-on (no competitor account, no benchmark). The
"Unknowns" list at the end of Part 3 records what the first day could not verify; Part 4 says
which of those were closed and which remain open. Research was documented from public sources
only.

---

# Part 1 — W1. Personal always-on AI agents


Tier A = vendor primary · B = research/benchmark · C = press/blog/hands-on

### Category definition (Willow, 2026-12-09, tier C)
Source: https://withwillow.ai/blog/personal-ai-agents-compared-instinct-grok-bot-muse-dots-claude-duet-and-town
Four traits every personal agent shares: (1) own cloud VM, (2) own browser, (3) proactive, (4) lives where you already talk (text, WhatsApp, iMessage, email, Slack, phone call).
Launches: Grok Bot beta 2026-08-11 · Muse 2026-09-08 · Dots 2026-09-29 (DevDay) · Claude Duet 2026-10-21 · startups Instinct + Town already live.

| Agent | Maker | Front-ends | Reaches apps by | Proactive by | Price/access Dec 2026 |
|---|---|---|---|---|---|
| Instinct | Spear Street Technology (Noah Shinn, ex-Sierra) | iMessage, WhatsApp, SMS, phone calls, own email address | email, messaging, calendar, screen + location; browser with login Vault | follows up dropped threads, texts/calls you first | free, invite only |
| Grok Bot | xAI | desktop app, iOS (Android coming) | signs into apps' own UI; connectors, plugins, MCP | routines learned from one demo; nudges on stalled work | beta; bundled with SuperGrok / Cursor Pro+ |
| Muse | Meta | Muse app, muse.ai, WhatsApp | built-in connectors with per-app access levels; visible browser | keeps working after app close; suggests ideas | free tier; $20 / $100 plans; US first |
| Dots | OpenAI | ChatGPT web/desktop/mobile, voice calls, Slack, Teams | 4,000+ plugins; own browser; your laptop with permission | read-only "proactive research" | Pro + Business Premium at launch, since Plus |
| Claude Duet | Anthropic | Duet app iOS/Android/claude.ai (+ Mac since Dec 10) | 6,000+ connectors/plugins in Claude Marketplace; cloud browser fallback | morning briefing, account checks every few hours | Pro/Max/Ultra/Team since 2026-12-10 |
| Town | Town | Town app, own @town.com email, Slack, WhatsApp, Telegram | 50+ integrations + custom MCP servers | stock + custom routines on schedules and triggers | free (30 chats/mo) then $15–$199/mo |

### Per-product features (feature → Arova has? )

#### Instinct
- No app at all: text/call only. Reachable anywhere texts work (CarPlay, watch). [GAP: no iMessage/WhatsApp/SMS/voice-call front-ends]
- Login **Vault** (excluded from model training by terms). Arova: credential vault — comparable.
- **Pays with one-time Link cards / Shop Pay**. [GAP: payments]
- **Trusted Network: coordinates with other people's agents, encrypted file sharing between them.** [GAP: cross-owner agent-to-agent; Arova federation is a non-goal D-15.3]
- Hands-on (Verge 2026-10-09, tier C): https://www.theverge.com/tech/1008254/instinct-agent-ai-hands-on-muse-dots — connectors: Google Workspace, Slack, Notion; good at vague instructions; volunteers relevant info unasked; missed a prerequisite hidden in a pop-up.
- Watch-outs (Willow): prompt-injection success, email sent without approval, inbox data kept after disconnect; training on data ON by default.

#### Grok Bot
- "Chief of staff" Bot coordinating specialist Bots; Bots message each other, share context in threads, work in group chats. Arova: lead/specialist orgs + consult/handoff — comparable.
- **Routine learned from one demo.** Arova: NL routine proposals — partial.
- **Per-Bot usage allowance** separate from plan limits. Arova: per-workspace daily budget + per-run cost — partial [GAP: per-seat budget caps? verify]
- Works through apps' own screens (GUI). [GAP: GUI browser]
- Dec 18 changelog (Desktop 1.13.1+, tier A: https://grok.com/product/bot/changelog) — notable items:
  - **Read aloud** (TTS) of a reply, stop reading. [GAP: TTS]
  - **Persistent "background"**: give a Bot a link/file/text to keep, removable later. [GAP: per-seat reference files]
  - **Skills that carry a folder of files** from its computer; open, edit, **Roll back**; a skill change **waits for review** (approve keeps text files); Bot's Library lists saved skills; a skill named in a reply opens read-only; skill keeps edits made in another chat. Arova: skills = Markdown + frontmatter, drafts→activation — [GAP: skill file attachments, versioned rollback, in-reply skill links]
  - **Point and Chat**: pick what's under the pointer on your screen and chat about it (chips on the draft). [GAP: screen-context input]
  - **Ask a team Bot to create a new Bot** on your account. Arova: roster proposals require Create team — comparable, by design.
  - Teams channel: Bot hears every post in a channel (routines on posts that do not @mention it) after admin approval. [GAP: channel routines without mention — verify]
  - Slack workspace access switch (let non-team members use the team's Bots). [GAP: external sharing]
  - **Admin "Send to bot" insight** when a Bot keeps waking another Bot for nothing, so the Bot fixes it. [GAP: admin feedback on wasted wake-ups → self-fix]
  - **A cloud agent can run on Windows or macOS**; Bot can download a file from a connected personal drive.
  - Voice calls: transcript + recording playback, spoken task up to 8,000 chars; Bot can join a meeting, toggle camera/mic. [GAP: voice calls]
  - **Usage banner "Optimize usage" before the weekly limit; "More usage requested" state.** [GAP: usage forecasting / top-up request]
  - Publishing an app reviews live app files for public access (Bots can publish apps). 
  - **An open chat follows rules you add or remove right away** (live rules). [GAP: live-editable rules]
  - Email draft checked and sent from a connected mailbox, incl. as a reply.
  - **A routine re-run within 15 minutes continues from its last run.** [GAP: routine run-to-run continuity]
  - Command palette, Find in chat. [GAP: command palette / in-chat search — verify in audit]
  - Payment approval with passkey; PR cards.

#### Muse
- **Watch its browser as it works.** [GAP: visible browsing]
- **Sentinel agent on the same machine must approve anything Muse sends to the internet.** [GAP: independent reviewer agent]
- Never sees passwords/payment methods (secure storage it can use but cannot read).
- **Per-app access levels (e.g. read-only email vs read+send).** Arova: policy gateway + capabilities — partial [GAP: per-connector access level UI]
- Long-term goals → action plans; builds small custom tools on the fly. [GAP: goal→plan decomposition; tool-building]
- Pays via Link one-time card with purchase protection. [GAP: payments]
- Dec 10 (tier A: https://business.meta.com/news/more-ways-to-grow-your-small-business-with-muse/): business connectors (HubSpot, Adobe, Zendesk, Hootsuite); plans posts in your voice; **"review what Muse got done and approve the next steps in one place"** [GAP: catch-up review + approve-next-steps surface]; Muse in Meta One professional plans: more usage, **dedicated workspace, access for your team**.
- Dec 18 (tier A: https://muse.ai/blog/muse-interests-connector): **Interests connector** — editable summary of your interests shared to other Meta apps; user can **create rules for what may/may not be shared**. [GAP: memory export rules / what may leave the workspace]
- Watch-outs: less insight than Dots; cannot read plan details from receipts; Shop Pay/1Password/full VM encryption "coming".

#### Dots
- **Own cloud computer + browser you can inspect at any time**; activity view to stop any running task. Arova: stop-means-stop — comparable; [GAP: inspectable computer]
- **Message or call you in ChatGPT, Slack or Teams with progress and questions.**
- **Custom Rules: allow / require approval / block specific actions.** Arova: policy gateway — partial [GAP: user-authored natural-language rules]
- Proactive research is **read-only** (can look for ways to help, cannot send/change/browse while away).
- Sign in with 1Password; pay with ChatGPT Wallet; **use your own laptop when you allow it** (Arova's local sandbox is the analogue).
- Dec 2: on Plus; Pro in EEA/UK/CH. Dec 8 + Dec 15 (tier A: https://help.openai.com/en/articles/6825453-chatgpt-release-notes): **Email your dot — a claimed email address; forward threads/attachments; CC it; it emails back; on Plus/Pro/Business it can email third parties from its own address, read replies, compare offers; only you can instruct it; CCs you by default; pre-approved sends skip asking; enterprise: off by default, admin enables.** Arova: per-seat inboxes (inbound only) — [GAP: outbound email from a seat's own address, thread-following, CC-by-default policy]
- Dec 15: iPhone Reminders, Contacts, Home (smart home), Alarms via plugins. Dec 17: **Apple Watch app** (messages, dictation, voice call from the watch).
- Watch-outs: ~$100/mo; lives in ChatGPT sidebar; Codex/Work tasks share usage.

#### Claude Duet
- **Out of research preview 2026-12-10** (tier A: https://claude.com/changelog/claude-duet-out-of-research-preview and https://claude.com/resources/articles/claude-duet-waitlist-lifted). iOS, Android, **Mac**, web; Pro/Max/Ultra/Team (Team on 2026-12-17, owners opt in); not EEA/UK/CH.
- Four stated improvements: **finishes more of the work · interrupts you less often · integrates more deeply with other Claude products · shows you more of what it's doing.**
- Checks with you before important actions (send email, purchase) **but not for a task you scheduled**. [GAP: scheduled-task pre-authorization is explicit]
- Morning brief: priorities, overnight updates, **prep for the day's meetings**; through the day tells you **what's urgent and what can wait**. Arova digest: model-free, no meeting prep, no urgent-vs-can-wait triage. [GAP: prioritised digest, meeting prep]
- "Hand it objectives instead of straightforward tasks" — long-running objectives. Arova: goals — comparable.
- **Tee up drafts in the apps you use; you control what gets sent.** [GAP: drafts staged in target app]
- **Delivers larger jobs as files: research briefs, financial models, slide decks, dashboards.** [GAP: artifact generation]
- Payments, signing, deleting always need approval; **moving money blocked even if approved**; health + finance categories blocked by default. [GAP: hard-blocked action class + sensitive-category defaults]
- Carries over memory, skills, connectors from the account. Can't watch/take over its browser; can't call/text; no Microsoft 365.

#### Town
- Every user gets a "Townie" with its **own @town.com email**; forward/CC like a human assistant; **learns your voice, your people, your patterns**. [GAP: writing-voice learning]
- **Stock routine library** (Morning Briefing, Auto-inbox, Decline Cold Outreach…) + custom; **fired by schedules, incoming email or webhooks.** [GAP: routine template library; email-triggered routines]
- **Per-tool rules**: "let your Townie label email on their own, but keep every draft waiting for you to send." Anything that sends/books/shares/writes waits for permission. [GAP: per-tool auto vs ask rules]
- Email: sorts by importance, drafts in your tone, **catches loose ends** (the intro you promised, the reply that never went out), joins any thread.
- **Person research lookups, on-demand + automatic meeting briefings, assistant-to-assistant collaboration (Pro), priority model routing (Power).** [GAP: contact enrichment, meeting briefings, cross-user assistant collaboration, per-seat model priority]
- Helper subagents used during a request cost no extra credits.
- Pricing (tier A: https://www.town.com/pricing, https://www.town.com/docs/billing/plans): Free $0 (30 msgs/30d, weekly briefing) · Starter $15 (daily briefing, inbox triage, 2 daily routines, 10 lookups) · Pro $49 (unlimited routines, all trigger types, assistant-to-assistant) · Power $99 (12,000 credits, priority routing) · Power Plus $199 (40,000 credits, 2-day SLA).
- Watch-outs: credit pricing unpredictable; one all-access assistant is a large permission surface; can be steered by instructions hidden in email.

#### Manus Cue
- Own email, phone number, computer, wallet. Dec 4 (tier C: LinkedIn): **Explore** (discover what Cue can do), **Built-in Phone — call Cue anytime (inbound voice call)**, **Cue's Phone — Cue makes calls for you (outbound)**. [GAP: voice calls both ways]
- Play Store 2026-12-18 (tier A): **scan a business QR code to spawn a dedicated Cue for that venue** (you confirm payment); **"Memory and Dream"** — remembers preferences, habits, learning progress; picks up where you left off; automations on schedule or events/conditions; **a team of Cue agents hands tasks to each other**; check progress and decide from the phone. [GAP: memory consolidation/"dream" pass; event/condition triggers]

### Operator hands-on ranking (Dagny / Will Holtz, 2026-12-14, tier C)
Source: https://www.dagnyai.com/blog/how-i-rank-the-five-personal-ai-assistants-i-use
Ranks: productivity+orchestration Grok Bot > Duet · interface Duet > Instinct · browsing Dots > Muse · creative Duet > Dots · everyday Instinct > Grok Bot.
- Uses **functional agents as leads** (finance, ops, GTM, legal) + "Hummy" chief-of-staff Bot; goes back to "the same functional agent lead I worked through the problem with"; asks an agent **"What were we waiting on again?"** → Arova's seat/org model is exactly this (structural match).
- **"I can actually see what my Grok Bots are learning"** — visible learning builds trust. Arova: reviewable memory/skills (match).
- Bots **onboard each other**; keep "Training Log" entries so other bots' plans link to sources.
- Duet: **multi-dimensional task list** — drill into a single slide, come back to one line; **progress circle / "waiting on your input"** → "whether I'm waiting on Claude or Claude's waiting on me." [GAP: waiting-on-me / waiting-on-you triage across threads]
- Persistence vs proactivity: Instinct and Dots "too persistent", turned Muse notifications off; **wants agents to come back only on an exception or when a human touch is needed.** [GAP: escalation-only-on-exception policy]
- **Graduated autonomy**: explicit about where bots check first, more autonomy as trust grows. [GAP: per-seat trust ladder]
- "I filed a ticket" beats "did you ever file that ticket?" — taking the next step.
- **Artifacts**: Duet + presentation skill → 13-slide draft in Claude Artifacts; team refines slides together; **brand guidelines followed across assistants.** [GAP: deck/doc artifacts; brand/voice guidelines as shared memory]
- **Token cost**: Duet burns far more tokens than Claude Code for the same task → retreats to Claude Code. (Arova's cost attribution is the counter-position.)
- Dots: **"start with whatever I've selected on my screen"**; coordinates across Grok Bot and Claude via Slack; **Codex shared LinkedIn/X writing skills with a Grok Bot in Slack** → cross-vendor skill portability + agent-to-agent over Slack. [GAP: expose Arova seats/skills to other assistants (MCP server / A2A)]
- Muse: **watch it scroll Etsy in the conversation; "go back a few and show me more like that one."** [GAP: live visible browsing with steering]
- **Grok Bots make voice calls** (to customer service).
- **Multiplayer AI**: connected his Instinct to his mom's. [GAP: cross-user assistant-to-assistant]
- **"Why a tuned Grok Bot setup doesn't just travel"** (https://www.dagnyai.com/blog/why-a-tuned-grok-bot-setup-doesnt-just-travel) — moving a tuned setup to another company is hard. [GAP: portable seat package export/import]
- Grok Bots write what they learn to **Notion** so Claude Duet can continue the work. [GAP: external knowledge-base sync]
- Left **OpenClaw** quickly: "I'd granted too much access without a clear way to audit or manage permissions." → validates Arova's positioning.
- Dagny is building "a side project along the lines of T3 or Orca to help coordinate these agents."
- Models: GPT-6.3 Astra shipped (visuals leap); Grok Bots "light on reasoning and planning".

### Adjacent product in the same space: Willow Scout (tier A)
Sources: https://docs.withwillow.ai/scout/ · https://withwillow.ai/scout/
A **governance gateway for personal agents**: connects the assistant you already use (Instinct, Muse, Grok Bot, Dots, Town, Duet) to work apps (Gmail, GCal, Slack, Notion, GitHub, Jira, Salesforce…).
- Holds sign-ins; **agent never sees a password or key** ("a key card, not your keys").
- **Per-tool mode: run freely / only in a session you started / ask every time; data-changing tools start in "ask".** [GAP: per-tool run modes incl. session-only]
- **Approve from your phone** (requests ring the phone). Arova: PWA push — comparable.
- **Guards: prompt-injection shield on by default; mask secrets and personal data before they reach the model.** [GAP: prompt-injection shield; PII/secret redaction in prompts]
- **Safety score** — rates what the assistant can do; one-click fix per recommendation. [GAP: workspace safety score]
- **Everything logged**: every sign-in, session and tool call in an activity view. Arova: audit + tool_calls ledger — comparable.
- "Skip the 16-checkbox permission" — per-task scoped access.

### User-complaint benchmark: Feedback Bench (tier B)
Source: https://www.feedbackbench.com/agents/dots.md (built 2026-12-14; 15 weeks of feedback from 2026-08-31)
Dots — why people leave:
- **One slow, crowded chat**: all projects in a single conversation; hard to follow; freezes on phones. (Arova: per-seat threads — strength.)
- **"It reports on the work instead of finishing it"** (ranked 13/13 on getting tasks done): status updates, must ask again, **unfinished work marked complete**, **ignores conditions users set**. (Arova: "never describe unexecuted work as complete" — strength to keep proving.)
- **Alerts fail and it waits to be told** (1.7× other agents): alerts that never fire; cloud computer often unavailable; unprompted suggestions miss.
- Paying: allowance praised; price complained; **"agent spends usage on overhead and costly choices"**; **plan contents / usage meters unclear**. (Arova: cost attribution — strength; [GAP: usage forecast / clear meters].)

### More Grok Bot changelog items (Dec 15–16, tier A: https://grok.com/product/bot/changelog — 68 updates)
- Usage cards as a member approaches each limit: **"Request upgrade" / "Request higher limit"** (admin-managed per-member limits). [GAP: per-member limits + top-up request]
- PR link → card (title, status, repo, author, branches, ±lines). [GAP: rich link cards]
- **Fullscreen computer with an exit shortcut** (human takeover of the agent's computer). [GAP: takeover]
- Connector OAuth/SSO sign-in; Disconnect + confirm. [GAP: OAuth connectors]
- **Team admin switches per capability class**: "Phone calls" switch (stop Bots placing calls, answering the texting line, registering caller ID). [GAP: admin capability switches]
- **Enterprise/org policy overrides workspace settings** ("Managed by your organization": local connector modes, localhost allowlist, remote triggers). [GAP: org-level policy layer]
- **Outbound secret detection**: a message that is only a hardware-key code asks "Looks like a security key press" and sends only after Send anyway. [GAP: outbound secret/OTP scrub]
- "Ask your Bot to turn drafts off/on → it shows a card and the setting changes only when you tap it" (agent cannot change settings silently). Arova: spec 41 — match.
- "A browser run that only partly finished can be sent back to keep working" (resume partial work). [GAP: resume partial browser/agent work]
- "Checks whether an interrupted action already went through so it never pays twice" (idempotent side-effects). [GAP: exactly-once side-effect guard]
- "When your Bot's model is not available… the Bot answers on another model instead of the turn failing." [GAP: provider fallback]
- **Tailscale hosts as computers** (your own machines via Tailscale). [GAP: bring-your-own-computer]
- "Talk to your Bot through the API and a connector needing sign-in gets a private sign-in link" (API conversations). [GAP: conversational API]
- Dec 15: **Apple Watch app** ("Call your Bot" complication); **emoji reactions on messages/cards**; **skill edit history — line-by-line diff, roll back or redo the Bot's latest change**; **routines run in Code Mode: the Bot calls its tools from code → faster, fewer tokens.** [GAP: Code Mode tool calling; skill version diff]
- Voice call posts cards/links/maps beside the spoken reply. Events near you + one-click tickets (consumer; not applicable).

### Google — "the new Gemini agent" (2026-12-14, tier A: https://blog.google/innovation-and-ai/products/gemini-app/new-gemini-agent/)
US/CA/AU/KR; mobile, web, macOS, Windows; free.
- **One ongoing thread that remembers where you left off** ("Agent" tab): quick questions, ongoing plans, background errands in one conversation.
- **Morning rundown**: top priorities, schedule clashes, key updates from inbox + calendar. **Stays quiet unless something is worth the nudge** (unpaid invoice before late fee, double-booking, urgent email, unfinished to-do). **"Tell it in plain language and it adjusts."** [GAP: NL control of what is watched; priority triage in digest]
- **Real-time visual cues**: animated logo shows listening / thinking / working quietly / paused for input; morphs into app icons as it works. [GAP: live activity indicator]
- **Live progress in Activity; jump in and take over the screen yourself; voice or 1-tap approval.** [GAP: takeover; voice approval]
- Background web work in **hardware-isolated VMs** ("Agent Compute Engine"); independent controls over history and connected apps.
- **Chat and Tasks merge** — "automatically knows what to do from your prompt without a toggle." [GAP: auto chat→agentic routing]
- **Signs in via Google Password Manager without exposing passwords**; stages draft replies in Gmail.

### Apple / Amazon / Microsoft (Dec 2026)
- Apple (tier A: https://www.apple.com/newsroom/2026/12/apple-expands-siri-ai-to-even-more-helpful-with-27-3-software-updates/, 2026-12-14): iOS 27.3 — Siri AI does complex tasks across Apple apps; **third-party "app skills" support coming in spring**; on-device agents being built (job listing, 9to5Mac 2026-12-19); proactive Siri maybe 2027 (Gurman). → the whole market converges on "skills".
- Amazon Alexa+ Update 12 (tier C: getsmartscene 2026-12-03): **multi-step commands in one request**; routine by voice; model-agnostic routing (Nova + Anthropic); limited free plan; $19.99/mo standalone.
- Microsoft Copilot app (tier A: https://support.microsoft.com/en-us/microsoft-365-copilot/learning/changes-microsoft-copilot-app): unified personal/work/school app with M365 apps inside; **retiring Podcasts, Deep Research, Group chat; Mico removed from Voice**; agents/multi-step need M365 subscription. Sign-in deadline 2026-12-31.

### User-satisfaction rubric: Feedback Bench 1.1 (tier B)
Sources: https://feedbackbench.com/llms.txt · https://feedbackbench.com/method.md · per-agent pages https://feedbackbench.com/agents/<slug>.md
Built 2026-12-14; 13 agents; 53 criteria in 9 areas; window 2026-08-31 → 2026-12-13; sources Reddit/X/YouTube/App Store/Play Store.
**Ranking:** 1 Muse (Meta) · 2 Hermes Agent (Nous Research) · 3 Hark (Hark Labs) · 4 OpenClaw (OpenClaw Foundation) · 5 Grok Bot · 6 Instinct · 7 Claude Duet · 8 ChatGPT Dots · 9 Wabi · 10 Gemini Spark (Google) · 11 Fo (Wajo) · 12 Cue (Manus) · 13 Poke (The Interaction Company).
**The 9 areas and 53 criteria (a ready-made definition of "good"):**
- Paying (billing): price_level · entry_plan · usage_cap · **token_efficiency** (bot-to-bot chatter, rereading long history, priciest model, unrequested work, captcha loops) · plan_clarity · purchase_flow
- Access & setup (access): availability · platform (phone/tablet/desktop apps) · sign_in · **setup** (effort to set up and train)
- Connecting (connect): coverage · account_link (staying logged in) · site_blocking (captchas/IP bans) · local_device (act on the user's own phone/computer) · file_transfer
- Talking to it (ask): channel (messaging apps) · voice · **conversation (threads, parallel tasks organised)** · speed · app_client (layout, rendering, localisation) · persona
- Getting tasks done (act): email · calendar · reservations · shopping · admin · finance · research · build (code/apps) · content (writing, images, video) · outreach (contact people/businesses) · computer_use · **stops_short** · **false_reports** (says it did something it did not) · accuracy · **instructions** (following rules and constraints)
- Running on its own (auto): proactive · routines · reminders (reach the user) · multi_agent · cloud_env (where it runs) · memory
- Staying in control (control): approval (too little/too much) · visibility · model (choice) · customize (behaviour, skills, persona)
- Trust (trust): data_use · access_scope · security (prompt injection) · refusals (false-positive guardrails)
- Vendor (vendor): support · uptime · updates (better or worse over time)

#### Complaints, by agent
- **OpenClaw**: setup is slow and needs maintenance (4.5×; "installs never finished, containers that would not run"); **updates break working setups (4.4×)**; running on its own needs servers + upkeep (12th/12): unstable VMs, thousands of leftover temp files, **"information got mixed up when I used it for several purposes → time to separate them by purpose."** Head-to-head: Hermes ahead 252 vs 61; "OpenClaw's wins centre on its app".
- **Hermes Agent** (#2 overall): **desktop/web apps feel slow and cluttered** (13th/13; "an AI vibe coded UI"; users chat through Discord/Telegram instead); **setup harder than expected (2.5×)** — "just setting a Hermes agent to use the correct model is so much harder than it needs to be"; **tasks stall or stop before finishing — "didn't verify its own work"**; browser/desktop control unsteady.
- **Grok Bot**: **usage runs out within days (2.3×)**, "usage rose while I changed nothing"; **updates break it, support unreachable**; **its own computer + memory unreliable** — computer times out, **"my bot's workspace storage was gone — all scripts, assets and tools"**, forgets instructions, "can't get it to organize its own memory"; **"bots on different seats cannot share work easily."** Wins: finishes tasks Muse fails; "give different tasks to different bots".
- **Claude Duet**: usage runs out fast ("one message used $100 of credit"; "credits draining while they do nothing"); **cannot reach enough accounts** (one Gmail at a time; fails captchas/bot checks); **waits for instructions, then sends too many reminders** — "cannot run jobs locally, does not react to incoming email"; "a reminder every 5 minutes about a task that expired 2 weeks ago."
- **Dots**: one slow crowded chat; reports instead of finishing; marks unfinished work complete; alerts never fire; cloud computer often unavailable.
- **Muse**: region-locked; "showed up in my apps without consent"; **refuses ordinary requests / stops halfway when flagged** (false-positive guardrails); voice calls don't work.
- **Instinct**: WhatsApp link fails; **agent silently stopped — "no error, no reset… silent failures defeat the purpose. we need clear alerts"**; accounts suspended with no reason.
- **Hark** (Hark Labs, rank 3): gets real tasks done before asked; "best designed app"; "easily passes bot checks that Claude Duet fails"; complaints: allowance runs out, support.
- **Wabi** (acts unprompted), **Fo** by Wajo (makes phone calls for you), **Poke** by The Interaction Company (iMessage, fun but unreliable).

#### What the complaints imply for Arova (design principles → backlog)
1. Setup must not be a hobby; updates must not break working installs. 2. Never lose an agent's files. 3. No silent failure — every stall surfaces. 4. Context separated by purpose (Arova's seats/orgs answer this). 5. Fast, uncluttered UI. 6. Picking a model must be trivial. 7. Verify before claiming done; never false-report. 8. Notification hygiene: no stale reminders; escalate only on exceptions. 9. Predictable usage + token efficiency. 10. Guardrails must not refuse ordinary work; refusals must explain and be appealable.

---

# Part 2 — W2. Self-hosted / open-source agents


Tier A = primary (repo, docs, release notes) · B = research/benchmark · C = press/blog. Stats from `gh api` on 2026-12-20.

### The cohort at a glance
| Project | Stars | License | Open issues | Last push | Positioning |
|---|---|---|---|---|---|
| openclaw/openclaw | 396,526 | MIT | 10,648 | 2026-12-20 | "The AI that really does things. Any OS. Any platform." OpenClaw Foundation (501(c)(3)) |
| NousResearch/hermes-agent | 274,404 | MIT (README) | 57,882 | 2026-12-20 | "The self-improving AI agent" / "the agent that grows with you" |
| aaif-goose/goose | 57,934 | Apache-2.0 | 643 | 2026-12-19 | now under the Agentic AI Foundation (`aaif-goose`) |
| CopilotKit/OpenBot | 16,578 | MIT | 439 | 2026-12-20 | "the open, self-hostable alternative to closed AI bots"; v1.3.0 on 2026-12-19 |
| stablyai/orca | 198,516 | MIT | — | — | control plane for fleets of coding agents (see W5) |

Feedback Bench 1.1 (tier B) ranks **Hermes Agent #2** and **OpenClaw #4** of 13 personal agents — self-hosted agents are now mainstream personal agents.

### Hermes Agent (tier A: README via gh api)
- Desktop app (macOS, Windows, Linux) + iPhone/Android apps + CLI/TUI; **one-line install** (`curl … | bash` / `iex (irm …install.ps1)`); native Windows, no WSL needed.
- Any model (Nous Portal, OpenRouter, OpenAI, own endpoint); switch with `hermes model`.
- **Front-ends: Telegram, Discord, Slack, WhatsApp, Signal, CLI from one gateway process; voice-memo transcription; cross-platform conversation continuity** (start on laptop, continue on phone). [GAP: Discord/WhatsApp/Signal; conversation hand-off between devices]
- **Closed learning loop**: agent-curated memory with periodic nudges; **autonomous skill creation after complex tasks; skills self-improve during use; FTS5 session search + LLM summarisation for cross-session recall.** Arova: memory proposals, skill drafts — comparable; [GAP: full-text search across all threads with summarised recall]
- **Cron scheduler with delivery to any platform**, natural-language automations, unattended.
- **Isolated subagents for parallel workstreams**, each with its own provider/model/limits chosen in Settings. [GAP: ephemeral subagents with own model/budget]
- **Six terminal backends: local, Docker, SSH, Modal, Daytona, Vercel Sandbox** (+ plugins). [GAP: pluggable execution backends]
- Research tooling: batch trajectory generation, trajectory compression.
- Most-discussed open issues (gh search): #24770 multi-provider memory routing (302 comments) · #143379 doc-chain read/governance/**compaction** · #97681 **Bots collaborate across gateways** · #158538 **Proactivity in Hermes** · #127647 Desktop idle resource burn · #127665 reply rendered twice · #64231 **plugin lifecycle-event catalog / hook taxonomy** · #137924 plugin credentials for Google Workspace.

### OpenClaw (tier A: README, releases, docs)
- "Your assistant, on your devices, in your chats": **Discord, iMessage, Slack, Teams, Telegram, WhatsApp and 20+ more channels; native apps for macOS, iOS, Android, Windows**; Control UI, CLI, TUI all attach to a local **Gateway** (control plane for sessions, tools, events, channels).
- One-line installers (bash / PowerShell) + onboarding wizard (`openclaw onboard --install-daemon`); npm global, Docker, Nix paths. [GAP: installer + onboarding wizard]
- State, memory, credentials on your hardware; **model providers and agent harnesses (Claude, Codex, local) are swappable plugins.** [GAP: pluggable agent harness]
- **Companion apps and "nodes" add voice, Canvas, camera, screen and device-local actions** (phone as a node). [GAP: device nodes — camera/screen/local actions from the phone]
- **ClawHub** — a skills marketplace. [GAP: skill marketplace/registry]
- Security posture: inbound messages are untrusted; DM channels pair unknown senders by code; tools run on host unless sandboxing configured. Daily update check on by default; anonymous stats opt-in.
- Dec 2026 release notes (2026.12.15–12.18): scheduled work **resumes after a Gateway restart without repeating a write that already succeeded**; queued web-chat messages never stuck/sent twice; **browser snapshots keep sensitive form values out of labels/refs**; long conversations keep the user's request in context when large tool calls crowd it out; approval granularity **once / for the session / saved to a role**; **automation self-improvement — suggests a script or clearer instructions from previous runs**; an agent can ask a question in another chat and have that chat's session answer; **Systems page: Gateway + paired machines with live load, memory and history charts**; live Google transcription for Talk and Twilio voice calls.
- Most-discussed open issues (nearly all robustness): gateway **memory leak 350 MB → 15.5 GB**; **WAL checkpoint never completes**; startup memory on ARM; **Windows: slow startup, unclean plugin shutdown, schtasks permission errors → unreliable restarts/updates**; `doctor --fix` idles 15+ min; **subagent completion silently lost — no retry, no notification**; short-term recall evicted nightly so the "dreaming" consolidation never promotes; large-session reads scan the whole transcript; realtime voice retains unbounded state.
- Most-upvoted feature requests: **Network Access Control (allowedDomains/denyDomains) egress firewall** · **Masked secrets — agent cannot read raw API keys** · **skill author-defined setup hook (script on install/update)** · read-only channel mode · opt-in reaction-triggered turns · per-agent worker isolation + VFS scratch storage · **session invite links / request-to-collaborate on multi-user gateways** · configurable memory recall eligibility · theme customisation · Telegram Business · Feishu · FreeBSD · per-sender node routing.

### OpenBot v1.3.0 (2026-12-19, tier A: https://github.com/CopilotKit/OpenBot/releases/tag/v1.3.0)
- Reasoning kept per model call in object storage with a 30-day lifecycle rule. [GAP: reasoning retention policy]
- Engine back-pressure: a LangGraph engine near its memory limit says it is busy; run retried elsewhere.
- Honesty fixes: "told people to ask an admin to turn on a feature no admin could turn on" → deployment answer carries **`notSetUp`** (which features this deployment lacks + who can set them up). [GAP: deployment capability self-description]
- **`openbot.parts-not-loaded` AG-UI event: a run reports which parts of the Bot did not load at start (instructions, memory, skills, apps, computer, person context) and names an app that did not answer mid-run.** [GAP: per-run "what loaded / what was slow" report]
- Onboarding: live preview of the workspace taking shape; connect up to ten popular apps during setup; first task recaps setup. [GAP: guided onboarding]
- **Per-model-family harness**: built-in Bots on Claude and GPT each get their own wording, answer length and self-check; benchmarked 49 tasks (42/47 vs 35 fully right). [GAP: per-model prompt harness]
- Mid-answer provider failure → Bot retries by itself and finishes; a tool call cut off mid-way is never run. "Asks once for what only you can say" (elicitation). [GAP: missing-information elicitation]
- Surfaces: web, OpenBot Mobile, OpenBot Cloud, Slack, Microsoft Teams, SMS.
- Open issue #1854: proposal to fork v1.0.3 to keep a "truly open-source version alive" (licence drift concern). #449: preflight hook before remote MCP calls.

### Goose (aaif-goose/goose) — most-discussed open issues
- **Support SEP-2640 "Skills Extension" (skills over MCP) as host** (#12068). [standards signal]
- **Fine-grained shell permissions: regex allow/ask/deny rules per command** (#11399). [GAP: command-level policy rules]
- **Render A2UI (agent-to-user UI) resources returned by MCP tools** (#12703). [GAP: generative UI from MCP]
- Define an OS sandbox boundary for shell and tool subprocesses (#12805).
- Consistent reasoning configuration/output across providers (#10821). **Collapse tool calls in a turn into a compact summary** (#11926); **where long tool outputs live** (#12704). [GAP: tool-call folding, tool-output storage]
- **Scheduled runs that fail mid-stream recorded as successful** (#11051 — the false-report bug Arova's invariants forbid); retryable provider errors retried with backoff + UI feedback (#10917); session storage interface; sessions WAL growth under concurrency; cannot delete chats in Desktop.

### What this cohort says users need (→ backlog principles)
1. **Install and onboarding must be trivial** (one-liner, wizard, desktop app). Arova today: clone + env + Postgres + drizzle push.
2. **Be where people talk** — WhatsApp/Discord/Signal/iMessage/SMS matter; phone continuity matters.
3. **Robustness is the differentiator in practice**: no memory leaks, WAL hygiene, clean shutdown, safe restarts and updates, nothing silently lost.
4. **Resource observability**: load/memory per process, paired machines (OpenClaw Systems page).
5. Egress control and secret masking are top asks — Arova's SSRF policy + vault already exist; make them visible and per-seat.
6. Skills are shared through marketplaces; skills-over-MCP is becoming a standard.
7. Tool-call clutter and long tool outputs need folding and storage.
8. Memory needs consolidation ("dreaming") and must not lose recalled entries.

---

# Part 3 — W3–W6. Standards, substrate, enterprise expectations, control-plane UX, capability vendors


Tier A = primary (spec, docs, release notes, repo) · B = research/analyst/benchmark · C = press/blog.

### W3. Protocols, standards and substrate

#### MCP — current spec revision 2026-07-28 (tier A: github.com/modelcontextprotocol …/docs/specification/2026-07-28/changelog.mdx)
Changes since 2025-11-25:
- **Stateless protocol**: protocol-level sessions and the `Mcp-Session-Id` header removed; **`initialize` / `notifications/initialized` handshake removed**; every request carries protocol version + client capabilities in `_meta`; **new `server/discover`** RPC (versions, capabilities, identity) used as a backward-compatibility probe.
- List endpoints no longer vary per connection; cross-call state uses explicit server-minted handles.
- `resources/subscribe` + GET endpoint replaced by **`subscriptions/listen`** (single long-lived POST stream for opted-in change notifications).
- Removed `ping`, `logging/setLevel`, `notifications/roots/list_changed`; log level per request via `_meta`.
- **Tasks moved to an official extension** (`io.modelcontextprotocol/tasks`): polling via `tasks/get`, `tasks/update` for client→server input; servers may return task handles unsolicited.
- **Multi Round-Trip Requests (MRTR)** replace server-initiated `elicitation/create`, `sampling/createMessage`, `roots/list`: a server returns `InputRequiredResult` (`resultType: "input_required"`); client retries the request with `inputResponses`. **All results carry a required `resultType`.**
- SSE resumability/redelivery removed — a broken stream loses the in-flight request; client must re-issue with a new request id.
- **AROVA TODAY: `src/lib/mcp.ts` pins `MCP_PROTOCOL_VERSION = "2025-06-18"` and opens with `initialize`** — two revisions behind. → backlog: MCP client upgrade (server/discover, stateless requests, resultType, MRTR elicitation, tasks extension, subscriptions/listen); handle servers that only speak the new revision.
- Security (tier B): **"MCPJacking"** (Air Security, 2026-08-27: https://www.air.security/blog-posts/mcpjacking) — 155 entries in the official MCP Registry pointed at expired domains; researchers registered them and got "full remote prompt execution on every agent that trusted them". "An MCP registry entry proves little about who controls the server behind it today." Also "Same Name, Different Server: silent drift in the MCP ecosystem" (arXiv 2609.14119, 2026-09). → backlog: connector trust — pin origin, record tool-list + description hashes, detect drift/rug-pull, warn before first call after a change.
- Enterprise shape (tier A, Salesforce 2026-12-02: https://www.salesforce.com/news/stories/agents-pricing-packaging-update/): the **Salesforce MCP Server exposes four tools — Discover (find skills/operations), Describe (load instructions), Dispatch (do), Dispatch read-only** — "progressive-disclosure MCP". → Arova's MCP client/registry should support this Discover→Describe→Dispatch pattern.

#### Agent Skills (tier A/B)
- **Agent Skills joined the Agentic AI Foundation (AAIF) on 2026-10-22** (https://aaif.io/blog/agent-skills-as-a-bridge-we-can-ship-while-agent-standards-mature, 2026-12-16). Repo: github.com/agentskills/agentskills.
- A skill is a **folder**: `SKILL.md` (YAML frontmatter with required `name`, `description`; optional `license`, `compatibility`, `metadata`; experimental **`allowed-tools`**) + optional **`scripts/`, `references/`, `assets/`** directories. Progressive disclosure: ~100 tokens of metadata per skill at startup, full instructions on activation, bundled files only when needed.
- "A skill instructs; it does not enforce." **No publisher identity, signature or provenance** → a third-party SKILL.md is supply chain. "allowed-tools pre-approves; does not authorize." "Instructions are not consent." "Skills do not resolve conflicts" (policy skill vs vendor skill).
- Goose issue #12068: support **SEP-2640 "Skills Extension" (skills over MCP) as host**. Apple: third-party **"app skills"** for Siri coming in spring (27.3).
- Grok Bot (Dec 18): skills carry **a folder of files**, edit history, roll back, review before activation. Hermes: autonomous skill creation, self-improving skills. OpenClaw: **ClawHub** skills marketplace.
- **AROVA TODAY**: skills are **Markdown + frontmatter text only** (`saved-skills.ts` maps Claude `allowed-tools` / Gemini `tools`); drafts → activation, telemetry, self-modification loop. → backlog: skill bundles with files (scripts/references/assets), skill version history + diff/rollback, skill provenance/review + marketplace import, precedence rule when a skill contradicts workspace policy.

#### Agent-to-agent / client protocols (tier C: https://blog.pollack.ai/acp-has-left-the-editor-acplandscape/, 2026-12-08)
- **ACP** (Agent Client Protocol): 60 new clients since October, only 5 editors — dev environments outside the editor and **chat/messaging apps** are the growth; registry 46 agents (Amazon, Google, Meta among vendors); 182 PR queue. React UI in 65 of 90 clients; **AG-UI used in 3**; "ACP → AG-UI" reference bridge exists.
- A2A: signed Agent Cards as identity (CSA). AG-UI (CopilotKit) — OpenBot emits `openbot.parts-not-loaded` as an AG-UI CUSTOM event.
- → backlog (medium/low): expose Arova seats as an **MCP server / ACP agent** so other assistants (Dots, Duet, Grok Bot, Claude Code) can delegate to them; ACP client to drive external agents. Cross-vendor skill + agent interop is what operators already hack together over Slack (Dagny).

#### Computer use / GUI browser — the one unimplemented substrate item
- **AROVA TODAY**: `src/lib/sandbox.ts` provider contract already has `graphical`, `snapshots`, `takeover`, `multiScreen`, `pty` flags; local OS + WSL providers set them false and `browser()`/`stream()` throw "no GUI browser stream. Use a desktop provider for view/takeover." → the seam exists; a provider is missing.
- Reference UX (tier A, Anthropic, updated 2026-12-17: https://support.claude.com/en/articles/14128542-let-claude-use-your-computer-in-cowork): **local computer use in Cowork and Claude Code on macOS and Windows.** Order of use: **1 connectors → 2 built-in browser / own Chrome → 3 screen interaction** ("fastest and most reliable path first"). **Per-application permission; approval lasts the session and expires after 2 h idle / 24 h max; some apps off-limits by default**; owner switch for Team/Enterprise.
- Market: every personal agent ships a visible browser (Dots inspectable computer; Muse "watch it scroll"; Gemini "take over the screen"; Grok Bot fullscreen computer with exit shortcut).
- **Self-hostable options found (Dec 2026):**
  | Option | What you get | Self-host | License | Notes |
  |---|---|---|---|---|
  | **qdesk** (github.com/jackwangfeng/qdesk) | Linux + Chromium sandbox over HTTP: screenshots (PNG), click/type/scroll/drag, install apps, **watch the screen**; MCP server with 4 tools | Docker (Xvfb + xfwm4 + Chromium + agentd), boots in ~1 s | Apache-2.0 — **3★, last push 2026-05-07: a reference architecture, not a dependency** | vision-based, non-deterministic |
  | **screen-relay** (github.com/berryk/screen-relay) | **Desktop streaming + control for humans and agents**: watch a desktop in a browser, click/type/screenshot from the shell; up to 120 fps | Linux VM, sandbox or container | Apache-2.0 — **0★, first pushed Nov 2026: reference only** | closest in shape to "watch + take over" |
  | **E2B Desktop / E2B Embed** (e2b-dev/desktop 1,591★, pushed 2026-12-18; e2b.dev/open-source) | MicroVM sandbox with graphical desktop; stream a window; SDK JS/Python | **E2B Embed = whole stack on one Linux machine (Docker Compose), "even runs on a laptop"** | Apache-2.0 | stronger isolation; heavier; Linux/KVM |
  | **browser-use 1.0.12** (PyPI 2026-12-08; MIT) | Agent **writes Python in a persistent REPL against raw CDP**; local Chrome (`Browser('chromium')`) or cloud; CLI + MCP server | Python ≥3.11 | MIT | "pin exact version — releases break things"; cloud key needed for defaults |
  | **Playwright/CDP directly (no extra product)** | `Page.startScreencast` frames + accessibility/DOM text snapshot + `Input.dispatch*` — a watchable, drivable browser with no VNC | runs natively on Windows and in WSL2/Docker | Apache-2.0 | **lightest and most mature; browser-only, no desktop; everything under Arova's control** |
- **Recommendation (my judgement):** build the Browser provider on Playwright/CDP first — it needs no new runtime beyond Chromium, works on Windows and WSL2, and maps 1:1 onto the existing `SandboxProvider` contract (`browser()` returns a stream URL from the screencast, snapshots = a11y/DOM text + screenshot, takeover = live view + input passthrough). Step up to E2B Desktop/Embed only if isolation between seats becomes a requirement. Use qdesk/screen-relay as design references only.
- Hosted-only (not self-host): Browserbase/Stagehand, Hyperbrowser, Kernel, Cloudflare Browser Rendering, Vercel Sandbox, Daytona, Scrapybara, Modal. Hermes offers local, Docker, SSH, Modal, Daytona, Vercel Sandbox as terminal backends.
- → backlog: **Browser provider** behind the existing contract (browser-only first via CDP screencast or qdesk; snapshots = screenshot + accessibility/DOM text; takeover = stream URL), per-app + time-boxed permissions, connector→browser→screen routing order.

#### Voice (tier A: developers.openai.com pricing, Dec 2026)
- **`gpt-4o-transcribe` is now Deprecated.** Live options: **`gpt-live-transcribe`** $0.017/min (live transcription) · **`gpt-live-1.2`** $0.05/min active audio, $0.07 audio+video, $0.02 standby · `gpt-realtime-2.1` $32/$64 per 1M audio tokens (mini $10/$20) · `gpt-audio-1.5`. Endpoints `/v1/realtime/transcription_sessions`, `/v1/audio/transcriptions`.
- Grok Bot: inbound + outbound voice calls with transcript + recording; Cue: "Built-in Phone" + "Cue's Phone"; Dots: voice calls incl. Apple Watch; Gemini Live gets agentic capability globally.
- **AROVA TODAY**: push-to-talk dictation through a Whisper-compatible endpoint only (spec 52). → backlog: transcription provider abstraction beyond Whisper-shape (OpenAI live transcribe, Deepgram, groq), TTS read-aloud, then a live voice-call surface (WebRTC/WebSocket to Realtime) — lower priority.

#### Observability & evals
- Foundry tracing GA (tier A, 2026-12-17): **server-side traces with no code changes**, 90-day retention, step through each span (latency, exceptions, prompt, retrieval), conversation view (history, tokens, ordered actions, run steps, tool calls, inputs/outputs), Agent Monitoring Dashboard.
- Vendors (tier C: theairankings 2026-12-05): **Langfuse** — MIT core (`ee/` separately licensed), acquired by ClickHouse 2026-01-16, OTel-native, free self-host. **Arize Phoenix** — Elastic License 2.0, one container (SQLite/Postgres), free self-host incl. SSO/roles/retention, traces + sessions + cost. "The standard is not settled — every tool claims OpenTelemetry support."
- **AROVA TODAY**: events + run steps + tool_calls ledger; **no spans, no OTel export**. → backlog: span model per run (model call, tool call, retrieval: latency, tokens, cost) + **OpenTelemetry export** so Langfuse/Phoenix/App Insights can ingest; 90-day trace retention view.

#### Payments, identity, governance (2026)
- **Stripe Vault** (tier A, 2026-12-18: https://stripe.com/blog/introducing-stripe-vault): agents provision **agentic tokens + single-use cryptograms across Visa (Intelligent Commerce) and Mastercard (Agent Pay)**; the agent never handles the raw card number; Link wallet for agents; Shared Payment Tokens adopted by Etsy, URBN.
- **Agent identity** (tier B, CSA "Agentic Identity" 2026-09): NIST CAISI AI Agent Standards Initiative (Feb 2026); OAuth 2.1 resource-server semantics for MCP; signed Agent Cards (A2A); SPIFFE workload IDs; **Microsoft Entra Agent ID + Agent 365** production; **Auth0 "Auth for MCP" GA May 2026**. "Focus is shifting from authentication toward governance — inventorying which agents exist, what they're authorized to do, how authorization is reviewed and revoked over time."
- **Microsoft Entra Agent ID** (tier A, learn.microsoft.com, 2026-11-17): **agent identity blueprints → individual identities with parent-child relationships** (consistent policy across many agents); OAuth 2.0 / MCP / A2A; third-party agents via sidecar or workload-identity federation; adaptive access policies, real-time risk detection, lifecycle management; **sponsors assigned; access intentional, auditable, time-bound; detect unusual activity, trace compromised tokens, block risky agents.**

### W4. Team / enterprise expectations
- **Gartner (tier B, 2026-05-26: gartner.com newsroom)**: **by 2027, 40% of enterprises will demote or decommission autonomous AI agents due to governance gaps found only after production incidents.** Uniform governance fails two ways: over-restricting simple agents → shadow development; under-restricting autonomous ones → risk. Remedy: **proportional governance by autonomy level — L1 Observe (read-only) · L2 Advise (drafts, human executes; accuracy/hallucination testing) · L3 Act with approval · (L4 Act)**, each a different trust boundary with its own controls (scoped data, auth, usage logging…).
- **Salesforce (tier A, 2026-12-02)**: "personal agents" (Claude, Copilot, ChatGPT) acting as the user inside Salesforce are included per seat; **metering by "agent actions"** (a read/create/update/Flow/Apex — not MCP calls); Discover/Describe free; failed requests not counted; pooled allowance; Enterprise 500 → Max 12,500 actions/user/month; **enterprise agents not mapped to a human seat are metered from the first action.**
- Microsoft: Entra Agent ID (above), Foundry tracing + Agent Monitoring Dashboard, Agent 365 control plane. Copilot app unified for personal/work/school (consumer features retired).
- Team-level table stakes seen across vendors (to cross-check with agent findings): agent identity + sponsor, permission mirroring / act-on-behalf-of, approval gates with per-action rules, audit + traces, admin console with org policy overrides (Grok Bot Enterprise "Managed by your organization"), usage limits per member with top-up requests, templates/gallery, presence in Slack/Teams/WhatsApp, evals, analytics dashboards, data residency.

### W5. Control planes for coding agents (UX to borrow)
- **Orca v1.4.316 (2026-12-20, tier A: github.com/stablyai/orca/releases)**: bot **folders** with drag-and-drop manual order; group chats needing another bot; **WSL reconnect** on Windows; **experimental Threads view — agent conversations from all workspaces in one list, move finished ones to Done**; terminal **link previews** (PR title, status, CI, diff size); **inline confirmations where you clicked**, errors beside the field; paused rebase banner / conflicted-file icon; **prompt-first agent launcher**; phone: model-switch timeline, "Viewed" marks on diffs, drafts kept while sending, share button for files the phone can't preview.
- **Conductor** (Melty Labs): Mac app + mobile + cloud; git worktree per workspace or **Vercel sandbox**; **workspaces shared with teammates who see who is active and prompt agents together**; per-workspace tests; several agents can share one workspace. **Vibe Kanban** (Apache-2.0): kanban board in the browser, each task gets branch + terminal + dev server. **Claude Squad** (AGPL-3.0): tmux + worktree.
- Comparisons (tier C): vibecompare.io (2026-12-07), crosswalk.to (2026-12-19), cmdbrief.com (2026-12-05), gitta.io (2026-10-21).
- → borrow: cross-workspace thread list with Done state; task board for agent work; inline confirmations; link previews with PR/CI status; presence + multiplayer prompting.

### W6. Capability vendors vs Arova's home-grown layers
- **Model gateway**: **LiteLLM** (self-hosted OSS): 140+ providers, virtual keys, rate limits, budgets, load balancing, retries/fallbacks, exact + semantic response caching, provider-side prompt caching, spend logs, Prometheus, OTel, inline PII guardrails, Evals API, LLM-as-judge guardrail; speaks `/chat/completions`, `/messages`, `/responses`, MCP, A2A. **OpenRouter** (hosted): `/chat/completions`, `/messages`, `/responses`; auto pricing; fallbacks; trace export. (Arize gateway comparison 2026-08-27.) → Arova is OpenAI-compatible, so **LiteLLM/OpenRouter already work as a provider base URL**; backlog: first-class "gateway provider" docs, per-seat model fallback, automatic pricing import, prompt-caching passthrough.
- **Memory** (tier C, agentmemory.to 2026-12-18): Mem0 (extracted facts; Apache-2.0 lib + server; OSS lacks graph/decay/Dream) · Zep/Graphiti (facts on graph edges with end dates; CE deprecated; reference servers unauthenticated) · **Letta (Markdown memory files in a git repo per agent — "MemFS"; root files always in prompt; every edit a commit; Apache-2.0 local)** · Supermemory (document-tied memories; local binary free to 10k docs). **Three of four now run a background "dream" consolidation pass** (Letta's dreaming subagents review recent conversations every few steps or on compaction). → Arova: reviewable notes + temporal validity + supersede chains ≈ Zep dates + Letta history, but **keyword/trigram only (no embeddings), no entity linking, no background consolidation, no per-person profile memory.**
- **Observability**: see W3 (Langfuse MIT core, Phoenix ELv2) — export, don't build.
- **Voice**: see W3 — dictation is cheap ($0.017/min live transcription); calls are $0.05/min (Live) or token-priced (Realtime).
- **Sustainability pattern across the cohort**: open-source self-host core + **optional cloud/relay for pairing and mobile** (OpenBot Cloud, Orca relay, Hermes portal, OpenClaw nodes) — relevant to Arova decision D-30 (self-host vs hosted): the relay for mobile push/pairing is the usual paid layer.

### Unknowns / not verified in this pass
- Whether `@anthropic-ai/sandbox-runtime` now exposes any display API (not checked); whether Playwright's Chromium runs headless inside Arova's WSL bubblewrap provider (not tested).
- MCP Registry GA status and GA date (only the security analyses were read).
- OpenAI Responses API / computer-use tool changes in Nov–Dec 2026 (not read).
- Nov–Dec Microsoft Ignite 2026 announcement list (search rate-limited).
- LangSmith/Braintrust current self-host terms.

---

# Part 4 — Completion pass: unknowns closed, thin specs made concrete (2026-12-21)

A second pass after the owner asked for the whole backlog to be covered. Method: built-in web
search, Exa, GitHub CLI and the npm registry. Agent Reach was upgraded to 1.6.2 first; its Reddit
reading failed on this machine (the page helper did not start), so Reddit content below was
reached through web search — thread titles are quoted, but their URLs were not captured.

## 4.1 Unknowns from the first pass, resolved

- **`@anthropic-ai/sandbox-runtime` has no display capability.** Latest is 0.0.84 (published
  2026-12-18; Arova has 0.0.81). The README describes macOS Seatbelt, a Windows `srt-sandbox`
  user plus WFP filters ("Windows: Alpha — uses a bundled `srt-win.exe` helper"), `allowPty`
  (macOS only) and `allowNestedUserNamespaces` (Linux). No display, GUI, browser or VNC API
  anywhere. The browser must be a separate provider. (tier A: npm registry, read 2026-12-21)
  → Also worth a test: whether 0.0.84 changes the Windows failure recorded in spec 19.
- **MCP Registry is still a preview.** Launched in preview 2025-09-08; API freeze at v0.1 on
  2025-10-24; no general-availability announcement found. (tier A:
  https://blog.modelcontextprotocol.io/posts/2025-09-08-mcp-registry-preview/,
  https://github.com/modelcontextprotocol/registry)
- **OpenTelemetry GenAI conventions exist and map onto Arova almost 1:1.** Repo
  `open-telemetry/semantic-conventions-genai`; every span is at **Development** status:
  `gen_ai.client.inference` (a model call), `gen_ai.execute_tool`, `gen_ai.invoke_agent.internal`
  (an in-process agent invocation — a run), `gen_ai.plan.internal`, `gen_ai.retrieval`,
  `gen_ai.memory.client`, `gen_ai.client.embeddings`, `gen_ai.client.invoke_agent` (remote),
  `gen_ai.create_agent.client`, `gen_ai.realtime_inference.client`,
  `gen_ai.user_speech.internal`. (tier A:
  https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/registry/README.md)
- **OpenAI computer use:** no late-2026 change found. The tool runs through the Responses API
  with the `computer-use-preview` model; you provide the environment and run the loop yourself.
  A third-party post claims it also powers ChatGPT Work and Codex (unconfirmed). (tier A docs)
- **Microsoft Ignite 2026 (Nov 17–20):**
  - **Entra Agent ID** now covers third-party and **local agents (for example Claude Code) as
    OAuth public clients**; adds **views for inactive and ownerless agents, shadow-AI controls and
    lifecycle policies for agent identities**; "Entra Agent ID for AI teammates" (frontier
    preview); the blueprint model with agent user accounts and sponsors.
  - **Agent 365** is positioned as the place to observe, govern and measure agents org-wide —
    "who gets paged when an agent takes an action".
  - **Microsoft IQ** unifies Work IQ, Fabric IQ, Foundry IQ and Web IQ; Foundry agents get
    Microsoft 365 context (mail, meetings, files, chats); **Work IQ integrates OpenAI and
    Anthropic**; "multiplayer AI" and Copilot Workspaces.
  (tier A/C: https://learn.microsoft.com/en-us/entra/agent-id/whats-new-agent-id,
  https://www.cloud-architekt.net/microsoft-ignite-2026-identity-recap,
  https://devblogs.microsoft.com/foundry/whats-new-in-microsoft-foundry-ignite-2026)
- **LangSmith self-hosted is an add-on to the Enterprise plan** (your own Kubernetes cluster, a
  licence key through sales). Braintrust's self-host terms were not found. The freely
  self-hostable trace targets are Langfuse (MIT core) and Phoenix (Elastic License 2.0).
  (tier A: https://docs.langchain.com/langsmith/self-hosted)
- **Still unverified:** whether Playwright's Chromium runs inside Arova's WSL/bubblewrap
  provider (a test for spec 62); pgvectorscale on Windows; sandbox-vendor pricing.

## 4.2 Making thin specs concrete

### Artifacts out (spec 69)
The 2026 pattern, used by Anthropic's own Office skills and by Hermes Agent's bundled
"Microsoft Office" skill: the agent writes real Office files **from code in its sandbox**, renders
previews with **LibreOffice headless** (`soffice --headless --convert-to pdf`), and verifies by
re-parsing. Python: `python-docx`, `openpyxl`/`XlsxWriter`, `python-pptx`. Node: `docx.js`,
`PptxGenJS`, `ExcelJS`, `Docxtemplater`. `loro-agent` writes a SHA-256 provenance sidecar next to
each artifact — the same idea as Arova's provenance rows. **Security:** "Document Conversion Is
RCE With a Progress Bar" (PandaStack) — converting *untrusted* documents needs strong isolation,
not just a container; this applies to Arova's existing upload parsing (spec 42) too.
(tier A/C: https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool,
https://arxiv.org/html/2612.13448v1,
https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/skills/bundled/productivity/productivity-microsoft-office.md,
https://www.pandastack.ai/blog/microvm-untrusted-document-conversion-isolation)

### Semantic memory (spec 74)
- **pgvector on Windows needs a C++ build** (Visual Studio C++ support) — awkward for a Windows
  host; pgvectorscale (Rust/pgrx) Windows support is unconfirmed; VectorChord ships PostgreSQL 18
  packages (Linux). Hybrid search best practice: Postgres full-text (BM25-style) + vector
  similarity, reranked (https://github.com/pgvector/pgvector,
  https://www.tigerdata.com/docs/learn/tutorials/hybrid-search).
- Three buildable tiers (my judgement): (1) the Docker Compose install (spec 68) ships a
  `pgvector/pgvector` image so semantic recall works out of the box; (2) where the extension
  cannot be installed, store embeddings as arrays and rank in SQL or in app memory — fine for tens
  of thousands of notes; (3) embeddings from any OpenAI-compatible `/v1/embeddings` endpoint,
  configured like a model provider, or a local model.

### WhatsApp and Discord (spec 75)
- **Official WhatsApp Business Cloud API:** a Meta Business Account with a verified business, a
  WhatsApp Business Account, a phone number not registered on the consumer app, a Meta developer
  app; **opt-in required; business-initiated messages need pre-approved templates; free-form
  replies only inside a 24-hour customer-service window**; per-message fees by country and
  category. (tier C: https://www.unipile.com/whatsapp-api-a-complete-guide-to-integration,
  https://hapwork.ai/en/whatsapp-business-api)
- **Unofficial libraries (Baileys, whatsapp-web.js) break WhatsApp's terms and numbers get
  banned**; OpenClaw uses Baileys. (tier C:
  https://squarecloud.app/en/learning/bots/baileys-vs-whatsapp-web-js-vs-cloud-api,
  https://www.reddit.com/r/n8n/comments/1we2e4x/waha_webjs_or_evolution_api_baileys_ban_rates)
- → For a product whose rule is "never pretend": **Discord first** (official bot API, free), then
  WhatsApp through the official API only, with the 24-hour window and template rule shown in the
  UI. Never the unofficial path by default.

### Code Mode (spec 79)
- Cloudflare's **"Code Mode"** and Anthropic's **"programmatic tool calling"** are the same idea:
  the model writes code that calls the tools, and the code runs in a sandbox with pre-authenticated
  bindings, so keys never reach the model. (tier A: https://blog.cloudflare.com/code-mode,
  https://blog.cloudflare.com/code-mode-mcp; Thoughtworks Radar "Programmatic tool calling")
- Benchmarks report roughly **120× cheaper and 18× faster on 100-item fan-outs, but less reliable
  on single, simple lookups; the crossover where it wins is around 16 tools** (tier C:
  towardsdatascience.com "Code Mode vs. Tool Calling Benchmarks Find a 16-Tool Crossover").
  Grok Bot runs routines in Code Mode (Dec 15); browser-use 1.0 is a REPL over CDP.
- → Conditional, not default: enable when a seat holds many tools or does fan-outs.

### Skills and marketplaces (spec 81)
`agentskills/agentskills` — Apache-2.0, 28,296 stars, last push 2026-11-04. `openclaw/clawhub` —
"Skill + Plugin Registry for OpenClaw", MIT, 9,598 stars, last push 2026-12-20. (gh api,
2026-12-21)

### Voice (spec 82)
Per-minute list prices read 2026-11-22 (tier C: https://speakvora.com/speech-to-text-api-pricing):
**Groq Whisper Large v3 Turbo $0.04 an hour** (10-second minimum per request), DeepInfra Whisper
Large v3 Turbo $0.0002 a minute, Deepgram Nova-3 $0.0043 a minute; OpenAI `gpt-live-transcribe`
$0.017 a minute. Groq and DeepInfra serve the OpenAI-compatible transcription shape Arova already
speaks → dictation is effectively a configuration matter today.

### Connector brokers (decision 87)
(tier C, OOMOL comparison 2026-09-17: https://oomol.com/blog/openconnector-comparison/)
| Broker | What is public | Self-host |
|---|---|---|
| **OpenConnector** | SDK (MIT), CLI, gateway, provider definitions, action executors, web console; core under its own license | Docker and Node.js, plus Cloudflare |
| **Nango** | Integration platform source and integration code | Elastic License 2.0; free self-host has a limited feature set; Enterprise tier |
| **Composio** | SDK monorepo only (MIT) — **the gateway is not public** | Enterprise arrangement only |
| **Pipedream** | Component code (source-available) | Hosted only |

### Push and the phone (spec 56 follow-on)
ntfy — itself an installed-PWA product — documents the same limits Arova's web push has: iOS needs
the home-screen install (Safari 16.4+), desktop generally needs the browser or app open, and a
self-hosted server must configure Web Push. ntfy topics are one HTTP POST away, which makes an
**ntfy channel** the cheapest extra path to a person's phone. (tier A:
https://github.com/binwiederhier/ntfy/blob/main/docs/subscribe/pwa.md)

### Evals (spec 17/45/54 follow-on)
The documented judge failure modes are **position bias, verbosity and self-preference** (tier B:
https://arxiv.org/html/2412.05579v2); a 2026 best-practice framework exists ("LLJ Cards",
https://arxiv.org/html/2609.24516v1); Princeton's 2026 review argues agent evaluation needs
**trajectory-level** assessment, not static question answering
(https://sage.cs.princeton.edu/trends/emerging-trends-paper.pdf). → Arova's substring scoring
stays the deterministic baseline; if a judge is added, rubric plus trajectory checks, with the
judge's verdict stored as its own row.

### Document parsing (spec 42 follow-on)
**Docling** is the usual open-source choice (PDF, Office files, HTML, images, audio → Markdown or
JSON, with pluggable OCR engines such as Tesseract, RapidOCR, PaddleOCR); Tesseract is image/PDF
only; PaddleOCR leads open models on accuracy in Reducto's 2026 benchmark; **Mistral OCR is an
API**. (tier C: https://reducto.ai/guides/best-ocr-models-accuracy-speed-cost,
https://github.com/docling-project/docling/discussions)

### Regulation
As amended by the Digital Omnibus (Regulation (EU) 2026/1744): **2 Aug 2026** brought Article 50
transparency duties (telling people they are interacting with AI; labelling synthetic content),
enforcement powers and GPAI penalties into force; **2 Dec 2026** added two new prohibitions;
high-risk duties for Annex III systems move to **2 Dec 2027** and Annex I to 2 Aug 2028. Practice
guides recommend an AI asset inventory of "every model, agent and tool". (tier C: Gibson Dunn,
regulation-ai.eu, Saviynt — reached through search summaries.)

### Enterprise platforms (fills the thin W4 slice)
- **Salesforce Winter '27** (tier A:
  https://trailhead.salesforce.com/content/learn/modules/winter-27-release-highlights/see-whats-new-slack-agentforce-agentforce-operations-and-sales):
  **Agent Optimizer** in Agentforce Builder tests an agent while you build it — runs realistic
  conversations, surfaces what breaks, fixes it, confirms the fix; **third-party agent
  orchestration over A2A** (orchestrate agents from AWS, Azure, Google, or act as a specialised
  subagent under an external orchestrator); **Integration Agent** "learns application workflows and
  delivers deterministic, governed execution without custom integrations"; Slack Code — a channel
  where people and a coding agent review diffs and live previews and approve before shipping.
- **AWS Bedrock AgentCore vs Google Gemini Enterprise Agent Platform** (tier C:
  https://gilferolino.com/field-notes/agentcore-vs-gemini-agent-platform): both sell the same ring
  around MCP/A2A — identity (AWS workload identities and delegated credentials; Google
  SPIFFE-based attested identity), policy at the gateway, memory, code execution, observability
  and evaluation; Google's Gemini Enterprise app is where employees "discover, share and run
  agents". The field note's conclusion is Arova's thesis: "MCP and A2A alone do not create a
  production control plane. The architectural value comes from adding identity, policy, discovery,
  rate limits, evidence and lifecycle around those protocols." And on memory: define topics,
  retention, deletion, isolation and provenance "before enabling automatic persistence".

## 4.3 What users of the cohort say on Reddit (reached through web search, 2026-12-21)
Threads in r/openclaw and r/hermesagent ("Just migrated my openclaw setup to Hermes agent…",
"Anyone else switch from OpenClaw to Hermes?", "How do you fix an AI assistant that keeps
overriding your instructions?", "Opinions about AI memory providers", "Unpopular opinion: Hermes
Agent takes the path of OpenClaw").
- **OpenClaw:** updates that break things (the most-cited complaint); **"constantly thinking but
  never doing"**; repetitive, looping actions (one agent kept pushing builds on its own until it
  hit Apple's developer limits); bloat; the effort-to-reliability ratio.
- **Hermes Agent:** **instruction overriding — ignores the user's instructions across sessions
  despite corrections**; slower and less token-efficient; feature bloat; fragmented memory
  providers; setup and security are its two weakest scores ("managed isolation fixes both").
- **Why people switch OpenClaw → Hermes:** task execution quality; easier setup and better default
  memory; **a checkpoint/rollback system OpenClaw lacks — the most concrete missing feature named**;
  reliability over speed; cron plus no forced UI.
- **Wished for:** native checkpoint/rollback; better-documented memory providers; updates that do
  not break; token efficiency without losing reliability.

### New backlog items this pass produced (my judgement from the evidence above)
| Item | Evidence | Lands in |
|---|---|---|
| **Seat checkpoint and rollback** — files, memory, skills and config at a named point; restore branches, never destroys | Reddit: "the most concrete missing feature" | spec 78 |
| **Repetition guard** — the same action N times pauses the run and raises attention | Reddit: "thinking but never doing", repeated pushes | spec 65 |
| **A correction becomes memory** — "don't do X" in chat is proposed as a reviewable note by default | Reddit: instruction overriding | spec 74 |
| **Inactive and ownerless seats**, a seat lifecycle policy, "who gets paged" per seat, an exportable agent inventory | Entra Agent ID (Ignite 2026); EU AI Act asset inventory | spec 66 |
| **AI disclosure on outbound seat messages** | EU AI Act Article 50 (in force 2026-08-02) | spec 73 |
| **Seat optimizer** — "test this seat now" with generated conversations while configuring | Salesforce Agent Optimizer | new spec 89 |
| **Teach by demonstration → deterministic routine** | Salesforce Integration Agent; Grok Bot "routine learned from one demo" | new spec 90 (research) |
| **ntfy channel** — one HTTP POST to a topic | ntfy docs | spec 75 |
