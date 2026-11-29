# Progress tracker
Current phase: **market brief rev 2 and the no-credential product slice** (2026-10-28), plus an opt-in **local OS sandbox** provider. Channels, the eval harness, the agent registry and the local-os provider are built and verified; the market research was widened from three products to thirteen with pricing, reliability and demand evidence. The local-os provider is fail-closed on this Windows host until the one-time `npx srt windows-install`; a successful sandbox command is the one unverified path. The root Phase 1 desktop measurements and the credential-bound work (live model key, native Slack/OAuth, search key) remain blocked.

## Session 2026-10-28 — read-only tool loop, search and citations

**Prove.** `npm test` **232/232** (13 new: 7 tool-loop, 6 web-search; plus the `toolLoop` normalisation assertion), `tsc --noEmit` ✓, `npm run build` ✓. Live against a local fixture model + search server (no vendor key): the SSE carried `tool running/completed` for `web_search` and a `delta` "Arova is a workspace [1]."; the stored message had `toolsUsed:["web_search"]` and `sources:[{title:"Arova docs",url:"https://example.com/arova"}]`; `events` had `web_search: ok (4ms)`; usage was 2 calls with reported tokens; the UI rendered the answer, the Sources link, and "read-only tool loop on · no shell".

- **Gateway:** `ToolDefinition`/`ToolCall`/`ModelMessage`, `tools` in the payload, `completionMessage`, `sseToolCallDeltas` (for future streaming tool calls).
- **Loop:** `src/lib/tool-loop.ts` — 4-step cap, JSON arg parsing, unknown/ungranted refusal, local tools + `web_fetch` + `web_search`, errors fed back, `tool.called` audit, `toolsUsed`/`sources`, honest partial stop.
- **Search:** `src/lib/web-search.ts` — SearXNG/Brave/custom, local-endpoint guard, 5 results, numbered citations. `web_search` is offered only when configured and the seat holds `web_fetch`.
- **UI:** per-agent **Tool loop** toggle, live `using <tool>` card, stored Sources line, composer note. The final answer is deliberately non-streamed while the loop is on.
- **Spec 21, D-25.** Fixture harness: `.impeccable/tool-loop-fixture.mjs` (test-only; not part of the app).
- **Not verified:** a real vendor model and a real SearXNG/Brave endpoint. The default environment still has no model key; without one, the tool loop is not reachable from chat.

## Session 2026-10-28 — improvement batch 2: audit export, sandbox reset/history, channel retries

**Prove.** `npm test` **219/219** (3 new: sandbox output cap, channel 5xx retry, channel 4xx no-retry; the throw case is now a retry test), `tsc --noEmit` ✓, `npm run build` ✓.

- **Audit export** (spec 20, D-24): `GET /api/export` returns a workspace-scoped JSON download with agents, teams, events, runs, steps, approvals, delegations, memory, sanitized channel status and sandbox status. It excludes message bodies, channel targets/tokens, model keys, session tokens and agent instructions; 5,000 rows per table. Live: 200 with `content-disposition: attachment; filename="arova-audit-2026-10-28.json"`; no `messages` key; channel rows have `targetHost` but no `target`/`token`; no cookie → 401. UI link in Settings → Agent registry.
- **Sandbox resilience** (spec 19): output capped at 20,000 characters with an explicit truncation line; `resetSandbox` deletes only the per-agent workspace and `sandboxes` row (runs/audit stay); the Sandbox tab shows the seat's workspace state and recent sandbox runs. Live reset deleted `.arova/sandboxes/950c…` and cleared the `sandboxes` row while the `Sandbox · Scout` FAILED run remained.
- **Channel retries** (spec 16): network/5xx retried twice with a short delay; a 4xx is a refusal and is not repeated; persistent failure says "after 2 attempts". Tests cover success-after-5xx, no-retry-on-4xx, persistent 5xx, and thrown fetch.
- **Still not verified:** a successful srt command on this host (one-time `npx srt windows-install`), and the srt policy checks (empty allowlist, metadata/loopback, concurrency, Chromium).

## Session 2026-10-28 — local-os provider implemented (opt-in, fail-closed)

**Prove.** `npm test` **216/216** (8 new sandbox tests: settings allow/deny, empty network, allowlist parser, capabilities, create + execute through an injected runner, non-zero refusal, browser/stream refusal, path traversal refusal, unconfigured refusal), `tsc --noEmit` ✓, `npm run build` ✓. Live with `AROVA_SANDBOX_PROVIDER=local-os`: the board reported `sandbox.provider:"local-os"` and the capability row; Integrations → Sandbox rendered the console; pressing Check created a real `Sandbox · Scout` FAILED run, an ERROR `sandboxes` row, and displayed the exact **REFUSED** "Sandbox user is not provisioned … npx sandbox-runtime windows-install" sentence. A successful command is **not** verified on this host until the owner runs that one-time UAC install.

- **`src/lib/sandbox.ts`** now has `UnconfiguredSandboxProvider` (default, refuses) and `LocalOsSandboxProvider` (`local-os`, `{graphical:false, pty:true, snapshots:false, takeover:false, persistentHome:true, multiScreen:false}`). It writes a per-agent `srt-settings.json` (workspace-only writes; `.env`/`.env.local`/`~/.ssh`/cloud credentials denied; empty network allowlist), runs the packaged CLI through `process.execPath` (not a host shell or `.cmd` shim), and returns stdout/stderr. `browser`/`stream` refuse; `destroy` removes the workspace; there is no snapshot.
- **Board:** `sandbox` payload (provider + capabilities), `runSandboxCommand` action with a real run + step + audit, `sandboxes` upsert `READY`/`ERROR`, and `sandboxAction` redirected to the honest sentence. `src/lib/sandbox.test.ts` 8/8.
- **UI:** Integrations → Sandbox tab with provider/capability chips, seat selector, command box, Run/Check and a copyable output/refusal block; Settings → Deployment limits shows `local-os · shell only, no GUI`.
- **Dependency:** `@anthropic-ai/sandbox-runtime@0.0.81` moved to **dependencies** (Apache-2.0; pre-1.0; adds a high `zod` advisory). `.arova/` and `.impeccable/srt-workspace/` are gitignored. `.env.example` documents `AROVA_SANDBOX_PROVIDER`, `AROVA_SANDBOX_ALLOWED_DOMAINS`, `AROVA_SANDBOX_ROOT`, `AROVA_SANDBOX_TIMEOUT_MS`.
- **Docs:** spec 19, D-23, README/PRODUCT/architecture/overview updated. The root D-27 option (e) and TASKS 1.9 remain the architecture record.
- **Not verified:** a successful shell command under srt on this host; the empty-allowlist/metadata/loopback/concurrency/Chromium checks; a GUI or headless-browser path. The provider is not a desktop and does not replace E2B/VM for one.

## Session 2026-10-28 — TASKS 1.9 SRT spike: primitive passes, srt blocked at the host boundary

**Prove.** `npm test` **208/208** after adding `@anthropic-ai/sandbox-runtime@0.0.81` as a **devDependency** (Apache-2.0, Node ≥22.12; no app import, so the gate is unchanged). `npx srt --help` works; the proposed filesystem/network/Windows config **passes `SandboxRuntimeConfigSchema`**; `npx srt "echo ok"` and `SandboxManager.initialize(...)` both **fail closed before any command** with: `Sandbox dependencies not available: Sandbox user is not provisioned (user=false, cred=false). Windows sandbox needs a one-time install (one UAC prompt): npx sandbox-runtime windows-install`. The agent did **not** run that install: it creates a local `srt-sandbox` user and WFP filters, a machine-level change that belongs to the owner.

- **Direct WSL2 `bubblewrap` primitive passed** on this host: with `--unshare-all`, `--ro-bind / /`, and a writable workspace bind, the sandbox wrote to its workspace (`FS_WRITE_OK`), could not open a TCP connection (`NET_BLOCKED`), could read the read-only root (`ROOT_READ_OK`), and could not write `/etc` (`ETC_WRITE_BLOCKED`). This proves the kernel primitive works here; it does **not** exercise srt's proxy or its policy layer.
- **Not run, and therefore not claimed:** empty-allowlist deny, loopback/metadata deny, `.ssh`/`.env` deny, two concurrent `SandboxManager` commands, headless Chromium under srt, and restart/persistence. They are blocked on the same one-time UAC install, or on WSL2 Node ≥22.12 + `socat` (WSL currently has `bwrap`, no Linux Node, no `socat`).
- **Audit note:** the new devDependency adds a high advisory via its nested `zod`; the project's **critical** audit finding is the pre-existing Next 16.2.6 advisory (fixed in 16.4.3), not the sandbox package. Pin the sandbox package and keep it dev-only until the spike passes.
- **Recorded:** `local-os` as option (e) in root D-27, `TASKS.md` 1.9, and A-10 in root `current-issues.md`. The capability row is `{graphical:false, pty:true, snapshots:false, takeover:false, persistentHome:true, multiScreen:false}`; it is an execution tier, not a desktop.

**Next action (owner):** run `npx sandbox-runtime windows-install` (one UAC prompt; on a shared machine use `--skip-profile-grant`), then `node .impeccable/srt-spike.mjs` and record the eight results. Alternatively, install Node ≥22.12 + `socat` in WSL2 and run the same script there.

## Session 2026-10-28 — market brief rev 2, channels, evals, registry

**Prove.** `npm test` **208/208** (17 new: 9 channel policy, 4 eval scoring, 4 registry projection), `npx next typegen` ✓, `npm exec tsc -- --noEmit` ✓, `npm run build` ✓ (routes now include `ƒ /api/channels/[token]`), `GET /api/health` ✓. All on this tree, with the dev server on :3000.

- **Market brief rev 2** — `context/feature-parity.md` rewritten (header now says "Market brief — rev 2"; filename kept so the historical links do not break). It covers 13 products/agents across hosted, self-host and infrastructure; a pricing band with per-row tier/date; reliability evidence (OSWorld 1.0 63.5% vs human 72.36%, OSWorld 2.0 ~44% long-horizon, WebVoyager ~89% self-reported); demand (McKinsey 40% of large orgs scaling agents, LangChain 57% in production); substitutes; a segment/positioning recommendation (self-host first, D-19); kill criteria; a 12-column matrix; and a gap ranking. Every row is labelled A/B/C or "unverified"; the refresh checklist is at the end.
- **Channels (spec 16, D-20)** — `channels` + `channel_deliveries` tables; `src/lib/channels.ts` (target redaction, Slack/generic payloads, SSRF-checked delivery, 8 s timeout, host-only errors); `createChannel` / `updateChannel` / `deleteChannel` / `testChannel`; `notifyChannels` hooks on routine completion, brief completion and approval requests; `POST/GET /api/channels/[token]` with a token scoped to one row, a 60 s atomic cooldown and the same `runBrief` path as `/api/trigger`; Integrations → Channels UI with test/disable/delete and the delivery ledger. A workspace-wide channel is outbound only; an org channel also receives.
- **Evals (spec 17, D-21)** — `eval_tasks` + `eval_results`; `src/lib/evals.ts` (substring score, `SKIPPED`/`ERROR` excluded from the pass rate, null for an empty suite); `createEvalTask` / `deleteEvalTask` / `runEvalTask`; each attempt is a real run + step; Automations → Evals UI with pass rate, counts, median duration, task/result rows and Run/Delete.
- **Registry (spec 18, D-22)** — no new table; `src/lib/registry.ts` (`buildRegistry` over exact SQL stats, `searchRegistry`); board `registry` field; Settings → Agent registry with filter, exact run/pending/routine counts and last-run status. No health score, no fabricated time.
- **Live checks.** Channel test to `https://httpbin.org/post` → `DELIVERED` (row stored); test to `https://example.com/hook` → `FAILED: example.com answered 405` (row stored, channel counters 0/2); inbound `POST /api/channels/<token>` → the local-provider lead failed honestly ("No provider was configured for the lead"), and the second immediate call → **429**; eval run with no model key → **SKIPPED**, score 0, real `Eval · Says READY` run; board registry matched the stored runs (Scout 1 run/FAILED, Ada 1 run/FAILED, Bo 0); UI DOM snapshots verified Integrations → Channels, Automations → Evals and Settings → Agent registry with real rows.
- **DB.** `arova_demo` did not exist on the shared PostgreSQL server; it was created and `drizzle-kit push` applied the new tables. `app_db` was not touched. The schema is additive only.
- **Docs corrected.** `README.md` no longer says "four tools"; it lists the eleven live tools, the channels/evals/registry surfaces and the honest boundaries. `PRODUCT.md` no longer says the worker/scheduler is deliberately not working; it records the worker, OIDC foundation, channels/evals/registry, and the remaining gaps. Specs 16–18 added; D-19–D-22 appended.
- **Not verified / not done.** No live model key is configured, so the eval `PASS`/`FAIL` path and a model-authored channel notification were not exercised (the scorer is unit-tested; the `SKIPPED` path is live). Native Slack Events/Teams/Telegram/email adapters, retries, channel-target encryption at rest, sandbox/computer, search/citations and a golden-task suite remain. The UI snapshots are accessibility-tree/DOM evidence, not saved screenshots. Nothing was committed; the tree already had unrelated uncommitted design/auth work before this pass.

## Session 2026-10-06 (night) — Midnight deepened, docs and tests re-pointed (D-18)
**Prove.** `npm test` **191/191** (the identity palette test now parses `src/app/globals.css` for live hexes, +2 tests over the retired-Graphite version), `npx next typegen` ✓, `npm exec tsc -- --noEmit` ✓, `npm run build` ✓ (all on this tree). Served-bundle grep against :3000: `azure-rgb` ×42, `var(--sec) 18%` ×1 (room-tinted aurora), 0 leftover `rgba(139,155,255,…)` family literals, 0 `--glass`, 0 `999px`, `var(--void)` ×5. Live captures: `.impeccable/shots-before/` vs `.impeccable/shots-after/` on workspace `91df4396-5201-414d-af11-dca9489ea8ac` — 9 frames each (overview, agents, org, scheduler, tools, settings, local-tools, memory, mobile), every after-shot byte-different from its before-shot, `CONSOLE: []`, no horizontal overflow at 1440×900 or 390×844, room aurora tinting / glowing state dots / gradient meters visible in the after set.
- **The drift this session closed (D-18):** two stacked design worlds. The stylesheet had shipped "Midnight" (void `#07080d`, azure `#8b9bff`, radii 8/12/16, aurora glows, `--grad`, glass chrome) while DESIGN.md and `context/ui-tokens.md` still documented the retired "Graphite Edition" (void `#131416`, azure `#7ba6ef`, radii 6/8/10) and `identity.test.ts` asserted contrast against the retired Graphite hexes — passing only because the live surfaces happened to be darker. Docs and test now measure the shipped palette.
- **Paint changes in `src/app/globals.css`:** six `:root` channel tokens (`--azure-rgb`/`--indigo-rgb`/`--violet-rgb`/`--ran-rgb`/`--waiting-rgb`/`--fault-rgb`) replacing ~40 hardcoded `rgba(...)` family literals; `.workbench` aurora now room-tinted via `color-mix(in srgb, var(--sec) 18%, …)` (Room-Colour Rule extended to stage light); glows on state dots (`.bd-row .st`, `.sp-dot`, `.node-line .dot`) and `.chip.waiting`; `.meter i` on `--grad` with glow; inset azure edges on `.sheet-bar`/`.code-bar`; `.agent-card-bottom` gap `4px 12px` (mobile "Available2 messages" jam fixed); three `999px` pills unified to `99px`; `#0a0d28`/`#07080d` literals replaced by `var(--on-azure)`/`var(--void)`; dead `--glass` token and the orphaned `.sp-kicker`/`.header-eyebrow` rules deleted.
- **Test re-pointed:** `identity.test.ts` parses the stylesheet (`readFileSync`/`fileURLToPath`) for `--sheet/--card/--raised/--panel/--azure/--ran/--waiting/--fault` and asserts the tokens exist and no surface equals the accent — it measures the palette the app ships, not one from history.
- **Docs:** DESIGN.md rewritten as "The Midnight Edition" (live palette in frontmatter, Depth-from-Light Rule replacing Flat-by-Default, light-layer token jurisdictions, single-use hex inventory, dated history D-14 → D-18); `context/ui-tokens.md` rewritten to the Midnight tokens with the channels-not-literals rule; D-18 appended to `context/decisions.md` with options, cost/reversibility and evidence paths.
- **Deliberately not done:** ~10 base-layer hover/scroll-transition steps recorded as cleanup owed (not re-painted this pass); `.impeccable/design.json` not regenerated (detector file mode declines while the dev server is up, site mode wants puppeteer — not installed, user's call); `npm run lint`'s 20 pre-existing react-hooks/unescaped-entities errors stay out of the gate; **nothing committed** (uncommitted Feature-15 auth files and `src/db/schema.ts` belong to that other work and were left untouched).

## Session 2026-10-06 (later still) — sign-in, the fetch policy, the guards, the window
**Prove.** `npm test` **190/190** (15 new: 6 auth-flow with real RSA keys and real JWS signatures, 6 web-fetch policy, 3 write-guard), tsc ✓, build ✓. Live: the earlier 17 checks re-run 17/17; `node .audit-live2.mjs` **7/7** (example.com read through `runTool`, metadata IP refused, loopback refused, http refused, cross-origin POST → 403, same-origin 200, 80-action flood → 429); `node .impeccable/verify-auth.mjs` **14/14** against a faithful local OIDC provider (`.impeccable/mock-oidc.cjs`: real HTTPS, real RS256, state+nonce+PKCE round-trip): owner signs in and claims the browser's workspace, a second browser joins as member not owner, the people list reaches only the owner, self-promotion refused, removal kills the live session on next read, state mismatch and unknown provider answer with sentences, sign-out is clean and the workspace survives. Pagination proven against a workspace seeded with 250 stored messages: window 200, `olderMessages:true`, `loadEarlier` returned the remaining 51, and `overview.messagesToday` read **250** from SQL while the payload carried 200 — the windowing cannot move a claimed total.
- **Feature 15 is built.** `users`/`memberships`/`sessions` (pushed; only the SHA-256 of the browser token is stored), `src/lib/auth-flow.ts` (PKCE S256, discovery with https-only endpoint trust, code exchange, JWKS RS256 verification of iss/aud/exp/nbf/nonce — a refusal is a sentence, never a partial identity), `src/lib/auth-sessions.ts` (claim/join/new workspace rule: your membership → the deployment's owned workspace → this browser's anonymous one → fresh; first person in is owner), routes `/api/auth/start|callback|signout`, the board's `identity` view (signed-in person; people list only to the owner), Settings › Account (provider buttons built from env, sign out) and the owner's People list with promote/demote/remove. The "cookie demo" line now reads what is true in each mode.
- **web_fetch is the first external tool** — `src/lib/web-fetch.ts`: https-only, no credentials, port 443 only, DNS resolved here with every answer required public (loopback/RFC1918/link-local-metadata/CGNAT/ULA/v4-mapped refused), manual redirects re-checked hop by hop, 512 KB / 10 s / text-only, script-and-style-stripped 4,000-char excerpt. The DNS-rebinding residual is named in the file's own comment, not hidden. Registry: 11 live tools, and the honest `whyUnavailable` still covers the remaining eight.
- **The write path got its queue items:** SameOrigin refusal (403) and a per-workspace token bucket (burst 40, 600/min sustained, 429 with a wait the client can state) on POST /api/board — `src/lib/write-guard.ts`, bucket pinned to globalThis so dev recompiles cannot hand every request a fresh full one.
- **Message windowing:** board payload carries the newest 200 messages / 60 runs / 300 steps / 60 approvals with `olderMessages`, a `loadEarlier` page of 100, and Load-earlier buttons on thread and channel; the three stored totals that ever lied (completed runs, pending approvals, messages today) are now SQL counts over all rows.
- **Found while verifying:** the first pagination pass moved `messagesToday` into the window by accident — 199 where the database said 250 — caught by the seeded-history check, which is why that check now counts permanently.
- **Blocked, unchanged:** live Google needs the OAuth client + three env vars (the flow activates behind `loadAuthProviders` the moment they exist — nothing else to build); `run_command`/`browser` need a sandbox provider; `web_search` needs a search key; the four `connect_*` need OAuth connectors; MCP transport needs a runtime decision.

## Session 2026-10-06 (later) — real tools, the multicolour rail, and the commit split
**Prove.** After this half: `npm test` **175/175** (5 new local-tools specs, RED-first), tsc ✓, build ✓. Live: `node .audit-live.mjs` 17/17 again; `runTool` over HTTP — calc `2*(3+4)→14` stored as a COMPLETED run with its step and a `tool.ran` event, `web_search` refused with its registry reason; `node .impeccable/cdp-palette.cjs` in real headless Chrome — six sections each computing their own `--sec` on rail bar/title/icons, local console 4 rows + runner, memory kind chips coloured, mobile no overflow, `CONSOLE: []`, 10 screenshots written with per-file md5 (`.impeccable/shots/palette-*.png`, committed as evidence). One capture lesson: the dev server missed a shell-appended CSS block (`cat >>` does not always trigger the watcher) — the first palette run proved rules absent while the file had them; restart + bundle grep is now part of the check.
- **Real tool execution (spec 05's 5.5, the piece that needed no credential):** `src/lib/local-tools.ts` — calc (shunting-yard parser, unary minus binds its own operand, refuses anything non-arithmetic), world clock (IANA-validated `Intl`), JSON pretty/path transform, node:crypto checksums with an explicit `algo::` grammar so plain text mentioning "md5" stays its own text. Registry: four entries `kind:"local", available:true`; the live-set test now lists ten. Server: `runTool` action — grant-checked, real run + step + audit, `initiator:"person"`. UI: Integrations → Local tools tab with a Run-as-seat console. The model still raises no tool calls — these execute when a person presses Run; the ten credential/runtime-bound tools keep their `whyUnavailable`.
- **Multicolour without breaking the doctrine:** the user's read was "monochrome" — true by design (D-14 rationed colour to one accent). The budget moved to *rooms*: `SECTION_COLORS` in identity.ts, `--sec` on the workbench and each rail button, painted on rail active marks, panel titles/icons/hairline, tabs and pane headings. Identity stays exactly three tints (the 30° arithmetic against accent+state is unchanged); state stays green/amber/red; azure still owns every button and focus. Violet (Integrations) and rose (Settings) exist only as room paint. Documented as the Room-Colour Rule in DESIGN.md + ui-tokens.md; frontmatter gained the six `sec-*` tokens.
- **Commits:** the whole audit tree landed as five local commits (`b8d5987..6d766e1` + docs), no push. Split: build/fonts · lib fixes · server+tools · UI+palette · deploy/seed. Each commit is green on its own (registry additions ride with the lib commit that includes their tests; the console UI commits after the action it calls).

## Session 2026-10-06 — audit, gate restoration, and 25 fixes

**Prove (recorded per workflow rules).** Gates after the fixes, on this tree: `npm test` **170/170** · `next typegen` ✓ · `tsc --noEmit` ✓ · `npm run build` ✓ (5 routes). Live: `node .audit-live.mjs` against the dev server on :3000 → **17/17 pass** (fresh workspace → team → seat → lead → trigger create → fire honest-FAILED → second-fire **429** (atomic claim) → hits=1 → cron secret ✓ / wrong-secret 401 → revoke → 404; scheduler `state:"live"`; `limits.maxDelegations:1`; memory save→board round-trip). In-app DOM probe: workbench renders, fonts loaded (self-hosted), zero console errors, no horizontal overflow. **Not visually signed off** — the new memory-edit affordance and drawer button were checked at DOM level only; a human look is owed.
- **Gate restored, not invented:** `npm test` did not exist in `package.json` despite being the documented gate. Added (`node --test "src/lib/*.test.ts"`); 161 existing tests then run, 9 new ones written first (below). `build` failed on `next/font/google` — this host's TLS kills the Rust-side fetch (curl/CRL class); downloaded the three variable woff2 latin subsets to `src/app/fonts/` and switched `layout.tsx` to `next/font/local`. Same fonts, build now works offline.
- **Schema drift:** `scheduler_heartbeats` was in `schema.ts` but not in `arova_demo`; applied with `drizzle-kit push` (verified-owned DB).
- **Capability escalation (the one that mattered, spec 05):** `normaliseCapabilities` fell back to **every live tool** when a payload carried `tools: []` — revoking everything silently granted everything. Array presence is now authoritative; malformed `mcpInheritance` objects (`{}`, `{named:"x"}`) normalise instead of throwing at read time. RED confirmed first.
- **Gateway:** the documented `stream_options` fallback was dead code (`requestUsage` never reassigned) — a rejecting endpoint failed the user's message; now one retry without the usage frame on 400/422. `usage` keys present but null recorded `{0,0}` as *reported* (estimation flag lied) — now strictly-typed numbers or "not reported". `Retry-After` was slept **on top of** the fixed backoff — now replaces it. `PROVIDERS=xai` duplicated the built-in option — de-duplicated.
- **Memory:** superseded notes were excluded only within the fetched pool, so a replacement that missed retrieval let the stale fact in — now a `NOT EXISTS` clause in both SQL passes; `orderBy(sql\`2 desc\`)` discarded the computed `ts_rank` — now orders by it; NaN dates no longer poison the sort; a stored note can no longer forge a second labelled line in the injected block (newlines flattened, asserted with a hostile fixture).
- **Scheduler/worker (live-measured):** the reaper could close a **RUNNING org brief** as interrupted (only routine ids were tracked) — brief runs now register in `liveRuns` until `finishRun`; stuck runs are reaped on board reads too, not only under worker/cron; "Run now" behaviour unchanged (human intent still runs a fatigued routine — recorded, not silently changed).
- **Trigger door:** the cooldown was a read-check-then-write (two simultaneous webhooks both ran a brief) — now a single conditional UPDATE claim (`WHERE last_fired_at IS NULL OR < cutoff`) with atomic `hits + 1`; proven live by the 429 check. Stale "there is no worker in this deployment" docblock removed.
- **Delegation honesty:** `.env.example`/README said `MAX_DELEGATIONS` default 1, the code said 2 — code now defaults to 1. `summonCeiling` conflated seat `maxTurns: 0` with absent — 0 now means "answer alone" (test added).
- **UI:** channel feed dedupes live posts by id (double rows during a brief); Stop clears `livePosts`; the 5 s poll no longer clobbers a settled stream (`abortRef` guard); error bodies are read for the server's sentence instead of surfacing "Unexpected token"; seat dots derive from each seat's **latest** run instead of any historic run ("a run is executing" fired forever on one old success); the activity drawer opens from every pane below 1250px; the dead **Connect** button (the route always throws "OAuth is not configured") is replaced by an honest statement; `approval_withheld`/`routine.fatigued`/`run.interrupted`/`trigger.*`/`memory.*` now reach the Record; memory notes are editable in place (server already accepted it), "from N post(s)" jumps to the channel posts, and the memories a reply was given are printed verbatim in the provenance and channel foot — Feature 12's "individually editable / expandable" UI promises closed. `window.confirm`, provenance truncation and the copy `.catch` gaps re-verified clean; one dead `answerChars` duplicate deleted.
- **Deploy/docs:** deleted the restored-but-dangerous `drizzle.config.json` (pointed `push --force` at `app_db`, another project's DB — the D-03 decision, undone by the restore; recoverable from git); the Dockerfile no longer runs `drizzle-kit push --force` on every container boot (needs explicit `DRIZZLE_PUSH=on`; compose sets it for its own DB); `.env.example` lost its inline comments on value lines (systemd keeps them *in the value* — `on  # …` failed `!== "off"` and left the worker on) and gained `POSTGRES_PASSWORD`, `DRIZZLE_PUSH`, built-in endpoint overrides; seed sample routines are inserted **disabled** (with the worker shipped, a seeded routine would otherwise really fire and spend the model budget on rows labelled "sample") and seeded runs carry `initiator:"routine"`; stale claims corrected in `overview.md` (no-worker), `decisions.md` D-15 (creator designation), `feature-parity.md` §1+matrix (dated corrections), spec 06 (six hues → three tints), README (`/.env` path, worker already shipped); `package.json` renamed from `nextjs-postgresql-template`.
- **Measured, capped, and still a decision:** a cold server start claimed the **whole overdue backlog at once** — 157 routines fired in the first tick (all honestly FAILED without a provider key; fatigue would switch them off within ten). Fixed the blast radius: a tick now visits at most 20 workspaces and claims at most 20 due routines per workspace (was an unbounded workspace fan-out on `limit(4)`), so a re-armed server drains in steps. The open question stays the user's: a routine overdue by *days* still fires once on the next beat — backfill-quietly vs. flag-as-missed is a product call, not a bug.
- **Deliberately not changed this session:** trigger tokens stay in the board payload (spec 11 puts the copyable curl line in the channel; the workspace cookie is the boundary of this demo); multi-insert org/team creation still has no transaction (risk recorded); `parseStreamDelta` remains a tested-but-unused export; SSE multi-line `data:` frames (spec-legal, no known sender) untouched; the pre-existing `react-hooks/*` lint debt stays out of the gate.

## Always-on + Midnight UI (previous)

- **24/7 scheduler.** `src/instrumentation.ts` starts a worker on server boot (`src/lib/worker.ts` loop, `SCHEDULER_WORKER`, `SCHEDULER_INTERVAL_SECONDS`) that calls `tickAllWorkspaces("worker")`; `POST/GET /api/cron` (guarded by `CRON_SECRET`, constant-time compare, closed with 503 when unset) calls it for outside clocks and waits for the runs it starts. `scheduler_heartbeats` rows (one per driver) feed the board payload's `scheduler` object, so the UI claims "always on" only when a beat is recent (`src/lib/worker-config.ts`, 5 tests). Stuck RUNNING runs older than 15 min are closed as interrupted. Verified live: an overdue routine was claimed and executed by the worker with no board request.
- **Run now is real.** It previously recorded `WAITING_FOR_TOOL`; it now runs `executeRoutine` (initiator `person`, does not move the schedule or the fatigue streak). Verified against a mock OpenAI-compatible endpoint: run COMPLETED, answer posted to the thread.
- **Schedules.** "Every N minutes" (5–180), "Every hour", and "Every week" (= Monday 9:00) parse; the dialog's old "Every week" option used to save a routine that could never run. `ScheduleBuilder` replaces the dropdown and previews the next three runs. Re-arming now uses the routine's own timezone. First visit adopts the browser time zone once.
- **UI.** Midnight palette (indigo→violet accent, aurora glow, glass chrome) layered in `globals.css`; 24/7 control room (`AlwaysOn.tsx`), first-run welcome, scheduler indicators in the pulse strip, panel, board footer and settings.
- **Deploy.** `deploy/Dockerfile`, `deploy/docker-compose.yml`, `deploy/arova.service`, `.github/workflows/arova-cron.yml`, `docs/ALWAYS-ON.md`.
- Not verified visually: no browser libraries in the build sandbox, so the redesign is checked by typecheck/build only. `seed/seed-demo.ts` had a `desc()` inside `and()`; fixed.

## In progress
- **Feature 15 — signed-in people (spec 15, D-17).** Foundation built and verified: `src/lib/auth-providers.ts` is the env-driven OIDC registry (`AUTH_PROVIDERS` + `<NAME>_CLIENT_ID`/`_CLIENT_SECRET`/`_ISSUER`, Google preset, generic issuers expose `discoveryUrl` only, half-configured reports missing **variable names, never values**, http issuers refused); the board payload carries a secret-free `auth` view and the settings line reads it live. **Blocked on the human:** a Google OAuth client in Cloud Console and the three env vars in `.env.local`; only then do I build + verify the `users`/`sessions` tables, the two routes, the cookie swap, owner designation and `/admin/people`. Per AGENTS.md I must not describe unconfigured OAuth as working, so the identity stays the honest cookie demo until that happens.
- Per-organisation memory (11d) is now built as Feature 12 org memory; the remaining unbuilt asks are real tool execution (5.5) and background workers, both infrastructure decisions for the user.

## Completed
- **Feature 14 — the OpenBot steals (2026-10-01, spec 14, D-17).** From `context/feature-parity.md` §7: the three ideas worth stealing from CopilotKit's OpenBot that were small, testable and needed no new dependency or credential, each with its failing test first. **Standing provenance** (`src/lib/provenance.ts`): `withProvenance` appends the name-source / mark-own-knowledge / never-disguise sentence **after** seat instructions and skills, so no seat can argue it away — wired at both prompt sites (`systemPrompt` covers chat + briefs + scheduled runs; `buildPeerPrompt` covers summons). **Fatigue rule** (`src/lib/fatigue.ts`): `nextFatigue` posts one message on the first failure after a success, stays silent 2–9, and ten consecutive switch the routine off with a final message and a `routine.fatigued` audit event; `routines.fail_streak` (pushed) backs it and a human `toggleRoutine` resume resets it; **FLAGGED count decision** — `WAITING_FOR_TOOL` counts as a failure to produce (the expired-key-fires-every-night case), reversible in one line. **Initiator** (`runs.initiator` = person|routine|trigger, default person): set at all three run-creation sites (`executeRoutine`→routine, `runBrief(…,"trigger")` from `/api/trigger`→trigger, else person) and printed in the Run rows and board Record. Built as the **seam, not the policy** — no headless path reaches a write today, so the column exists to force the first write-by-agent through a decision; recorded as a seam rather than claiming a policy. **Excluded on purpose:** OpenBot's 20-cap/15-min floor (our schedules are human-labeled ≥1h), take-the-wheel (no browser), deny-before-allow CEL (our boundary is spec 13's per-seat lists). Verified: **151/151 tests** (was 135 + 9 Feature-14 + 7 auth), typegen/tsc/build/health green, `drizzle-kit push` applied `fail_streak` + `initiator`; live on :3123 a fresh board read `initiator:"person"` on 3 runs and `failStreak:0` on 3 routines. **Not driven live:** a real ten-failure streak and a trigger-fired `initiator:"trigger"` row — one-line wiring over unit-proven functions, recorded as such.
- **Feature-parity study — third reference: OpenBot (2026-10-01, §7).** `context/feature-parity.md` gained a dated §7 read from the OpenBot repo/docs (README, architecture, routines, coworkers, automatic-learning), not press. Verdict recorded: OpenBot wins **substrate** (per-Bot gVisor container + browser + shell, fail-closed CEL policy gateway, real SSO/tenancy, a worker, generative-UI components), Arova wins **structure** (orgs, reporting lines, consult/handoff per-hop rows, the durable channel, per-seat budgets, any-endpoint) — and OpenBot has **no agent-to-agent structure**, so the §4 lead survives the third reference. The three cheap steals it surfaced are now Feature 14; the naming ambiguity was resolved to the linked repo (`CopilotKit/OpenBot`), not the `openclaw` lobster assistant, and said out loud.
- **Features 12 + 13 — organisation memory, the denial breaker, the inbound door (2026-10-01, specs 12 and 13, D-16).** From the parity study's ranked gaps, everything closable inside this repo. **Memory:** a `memories` table (team-scoped, author-attributed, `supersedes` chain, `source_ids`, `pinned`, `hits`/`last_used_at`) with a GIN expression index on `to_tsvector('english', text)` — chosen after probing the server (PostgreSQL 18.3, `vector` **not available**, `pg_trgm` installable), so this is keyword recall and the UI says so rather than implying semantics. `src/lib/memory.ts` is the pure half (5 tests, RED confirmed first): `memoryScore` (rank + pin bonus + recency), `selectMemories` (k ≤ 3 inside a 900-char ceiling, superseded rows excluded, what did not fit counted), `renderMemoryBlock` (every line labelled; the header states it is a record to weigh, not an instruction), `memoryProvenance`. Retrieval runs inside `planReply` and `runBrief`, scoped by `team_id` in the query; the reply's metadata carries the ids and the character cost, printed in `.prov` and `.post-foot`. Writes: `saveMemory`/`updateMemory`/`deleteMemory` (a seat's write is gated on org membership **and** the now-live `save_note` tool **and** plan mode), `distilMemory` (one counted call, proposals only, each saved by a human click). **Breaker:** `denialBreaker` (3 consecutive / 10 of 50 *decided* approvals) behind one `approvalReply()` shared by both reply paths — a withheld request yields an `approval_withheld` row and an audit event, never a new queue entry. **Door:** `POST /api/trigger` with a per-org bearer token (`createTrigger`/`revokeTrigger`, shown in the channel with a copyable `curl` line), running the same `runBrief` inside the request; 401/404/400/409/410/429 states; a 60s cooldown measured from the **end** of the work. **Two controls that lied, removed:** `maxTurns` is now the enforced summons ceiling (the channel bar prints the number the server will apply), and `buildReply` reaches the same `approval`/`build` decisions as the streaming path (L-13). `streamBrief` became `runBrief(send, isClosed)` + a thin SSE wrapper so a headless caller can run a brief. **Found while verifying:** the JSON and directive parsers read the model's raw text, and MiniMax-M2.7 enumerates the routing shapes *inside its reasoning block* before answering, so `parseRouting`/`parseTurn`/`extractJsonObject` were reading a hypothetical as the decision (L-14). `stripReasoning` now removes a closed block first at five call sites including the org and roster proposals, `splitReasoning` gained `.rest`, and distillation moved to the stream timeout. **Verified:** 135/135 tests, typegen/tsc/build/health green; **21/21 API checks on fresh workspaces** (memory save/read/hermetic refusal/supersede/forget, distil → 2 real candidates → saved, trigger create→fire→report-in-channel→429→401→revoke→404, `maxTurns: 1` forcing "completed without a teammate", lead-created seat recorded in the channel); the breaker's live path was proven in a focused run — three `approval_request` replies rejected, then `approval_withheld` with the reason — while the 21-check pass exercised it on a workspace where the router raised nothing, so that one line passed on the secondary condition and is recorded as such. Browser: memory and trigger panels captured at 1440×900 and 390×844, `CONSOLE: []`, no horizontal overflow in the document or in `.sheet-body`.
- **Feature-parity study vs Grok and OpenAI Dots (2026-10-01)**: `context/feature-parity.md`. Arova's own inventory written from the code, not the specs — two HTTP routes only, no upload handling anywhere, the twelve disabled tools each carrying their own `whyUnavailable`, and a probed stack note (PostgreSQL 18.3; `to_tsvector` works, `pg_trgm` installable, **`vector` not available**). Two research passes produced dated, status-marked inventories of Grok (models/modes, DeepSearch, Imagine, cross-chat memory, **Grok Bot with peer-to-peer agent coordination and per-run sandboxes**, Automations incl. email triggers, Grok Build's subagent worktrees, Team Bots, enterprise admin/audit, connectors + BYO-MCP, Agent Tools API) and OpenAI Dots (one persistent dot on its own cloud computer and browser, saved passwords never exposed to the model, hybrid memory with **no per-note review**, idle proactive work fenced read-only, Custom Rules, an **auto-reviewer with a 3-consecutive/10-of-50 denial circuit breaker**, Slack/Teams/voice, ~4,000 connectors, **no API and no dot↔dot messaging**). The matrix's finding: Arova leads on structure, attribution and legibility (orgs, reporting lines, the durable channel, per-seat budgets, any endpoint) and trails on substrate (memory, real tools, background execution, channels). Gaps ranked by buildability here, which put **org memory** first and produced `context/feature-specs/12-org-memory.md`; a denial breaker and turning on `save_note` are flagged as cheap follow-ons. Also corrected in the record: the "~$100/mo Dots price" repeated from a listicle is **not** stated by any OpenAI page — pricing is unannounced.
- **Feature 11 — the org channel (2026-10-01, spec 11, D-15).** `messages` gained a subject: `team_id` (nullable) with `agent_id` becoming nullable and a `messages_addressed_to_one_subject` check, so a row is either one seat's thread or one org's post, never both and never neither. `teams.creator_agent_id` / `lead_agent_id` and `workspaces.creator_agent_id` are plain uuids (a real FK would close a cycle the push cannot create) and are cleared where the seat is deleted. New pure module `src/lib/channel.ts` (9 tests, written first): `requestedOrgName`, `channelSubject`, `hermeticPeers`, `resolveLead`, `mayFoundOrg`, `mayStaffOrg`, `budgetStopRow`, `noReportStopRow`, `summarisePost`. Server: `postToChannel` is the single write path (author in metadata, because the row cannot belong to two subjects); `briefOrg` streams a brief to the lead — each summon is its own channel post with its `delegations` row pointing at that post, the report names the posts it built on, and the brief runs as a real `runs`/`run_steps` row so the in-flight post can be drilled into; `peersOf` is now hermetic (cross-org reach, which worked before, is deliberately gone); `createOrg` requires the designated creator when a tier is in force, refuses a name that already exists instead of suffixing it, sets the lead from the top of the chart and opens the channel with an attributed notice; `assignOrgLead` / `assignCreator` make the tier settable on existing data; a summon that fails posts a `channel_gap` row instead of killing the brief; a budget that cuts a brief short posts who was never asked (`budgetStopRow`) or who answered with no report (`noReportStopRow`). UI: `pane === "channel"` — org identity bar (seats, lead, stored post count, summons ceiling), `.channel-head` with the team brief and `.seat-chip` roster (state dot, `lead` marker, click opens that seat), the post stream with kind and state tags, the question printed above each teammate post in the reused `.consult` block, `.post-foot` provenance with a **Run steps** link into `RunDialog`, and a composer that briefs the lead. The bench stays on screen while a channel is open. L-11 closed (the typed name now reaches the proposal, the fallback and the `build` route). Fixes found while verifying: the router was spending unbilled calls; `splitReasoning` now finds a closed reasoning block anywhere (an unclosed one still only at the front); `.entry-head`/`.post-foot` overflowed at 390px; the live row kept claiming "asking X" after the peer answered, which also hid Stop; a brief's run summary printed raw reasoning markup. Verified: 127/127 tests, typegen/tsc/build/health green, and the spec's ten-point checklist run against the live endpoint at both breakpoints — see the status table in `context/feature-specs/11-org-channel.md`.
Design-system bookkeeping after the build: DESIGN.md gained the channel surface (Components → Organisation channel), the one-subject-per-row characteristic, two new Don'ts (never invent a participant; never let a channel go silent), and the ramp the stylesheet actually uses — `typography.scale` now enumerates the 9→26px ladder including the half-stepped chrome sizes, which is what the detector's 64 `design-system-font-size` findings were asking for. `--on-fault` was promoted to `:root` and the delete confirmation moved from an inline style hex to `.primary.solid-fault`, so no JSX carries a colour any more. The remaining one-offs the detector lists (`#3b4149` thumb, `#17140d` badge ink, `#575f6a` ghost hover, `#ffdbe4`/`#f5f7f9` text steps, the 9px/3px shapes) are now declared in the frontmatter as the deliberate single-use steps the prose already named. Not yet re-run: the detector's file mode declines while a dev server is up and its site mode wants `puppeteer` (not installed — a dependency call for the user), so the next fresh-context review should re-run it and the sidecar (`design.json`) should be regenerated with the channel component.
- **Graphite Edition (2026-09-30, session 2)**: the user replaced the shell with a "Studio Edition" (permanent icon rail + section panel) and asked for the design to be improved. Diagnosis: three `:root` blocks in one stylesheet and ~150 hardcoded hexes layered over the old token system, so the rail and activity board read as pasted on. Rebuilt as one dark world: six-step graphite surface ramp (`--void/--panel/--sheet/--card/--raised/--sunken`), one azure `#7ba6ef` with a **dark** glyph on its fills (a light accent cannot carry white text), dark-legible `--ran/--waiting/--fault`, 48KB single-source stylesheet replacing 66KB of stacked generations. Identity cut from six hues to **three measured tints** (sage/aqua/mauve) with the avatar glyph leading — `identity.test.ts` rewritten first (RED confirmed: 6 failures) to assert 4.5:1 on every surface and 30° separation from the accent and each state colour; 119/119 pass. Structure: the panel is titled by what it holds ("The bench", "Shortcuts", "Routines") and the work surface by the section, so nothing repeats; the Overview hero, the CSS orbital illustration, the four 30px stat cards (two reading `00`), the per-card `01 02 03` numerals, the eyebrow kickers and the duplicated Upcoming/Recent panels are **deleted**, not hidden; counts now read as one line of real numbers. Restored what the redesign had dropped: the `npm test` gate script, the direction contract (seed `14aada6d`, present in built HTML ×2), and moved a stale `drizzle.config.json` out of the tree — it pointed at `app_db`, another project's database. Detector: 0 findings. Verified live against the real endpoint: streamed reply with caret + Stop and 11 growing lengths, one user echo, provenance `COMPLETE Dahl · MiniMaxAI/MiniMax-… · 1061 chars · 200 reasoning · 266 tokens (est.)`, in-world delete confirmation, mobile section panel and activity overlay, zero console errors, no overflow at 1440×900 or 390×844. See D-14.
- **Three-column shell + organisation management**: icon rail, tabbed in-flow section panel, org manager (team CRUD, reporting lines, bench placement) with guarded server actions.
- **Studio Edition redesign** (superseded by the Graphite Edition above): Overview dashboard with server-derived workspace totals, agent roster, dark navigation, responsive drawers. Its warm off-white + lilac palette and CSS orbital hero were removed; the totals, roster, panel structure and org manager remain.
- **Historical milestones below** document the original cloned implementation before the redesign.
- **Feature 10**: the Workbench shell (D-12, direction B, seed `14aada6d`). Structure replaced, tokens kept. Left: `.bench` — the organisation **is** the navigation; `SeatNode`/`SeatBranch` draw teams from stored `manager_id` (trees) with a state dot from `seatTone` (runs + real pending approvals + due routines), stored message count and last-touch time; unaffiliated seats group under "Bench"; the flat agent tab list, the duplicate org section and the delegation hop list are deleted. Centre: the thread at an 80ch measure inside a 1120px column, and the reply's provenance printed **inline** beneath it as one `<details>` (`.prov`) — the taped `.slip` evidence margin, the agent-config slip, the TEAM/schedule/run slips and the printed `.key` legend are deleted, not collapsed. Right: `.board`, a four-section printer (In flight / Needs attention / Upcoming / Record) where every row names a stored run, delegation, audit event, approval or `next_run_at`, or a live SSE frame this client received. Also: `agents`-dialog deletion and routine deletion now confirm in-world (no `window.confirm`); fonts self-hosted via `next/font` (`--font-body/--font-display/--font-mono`, no CDN `@import`); follow-scroll pins the container instead of `scrollIntoView`; the pending user echo is guarded by `threadHasPending` so a running-work poll can no longer show the message twice; keyboard promises (`⌘K`, "Enter sends") are `.only-wide`; the composer says "Stop keeps what has arrived" while streaming. Verified: see the round below.
- **Feature 09**: real token accounting. `usageFromJson` / `usageFromSseLine` / `completionPayload` in the gateway (3 new tests), `stream_options.include_usage` with a one-shot fallback for servers that reject it, `model_usage.estimated` per-day flag, and every call site recording reported counts when the server sends them. Verified: a clean workspace row stored `in=140 out=66 estimated=false`.
## Completed (earlier)
- **Feature 08**: schedules that execute. `src/lib/scheduler.ts` (parseSchedule for the five saved labels + `Every N hours`, `nextRunAt` resolving wall clock through `Intl` so a zone and a DST-absent hour are handled by projection rather than special-casing, `isDue`, `missedIntervalMs`, `describeSchedule`) with 13 tests; `routines.last_run_at/next_run_at/last_status` with a due index; claim-by-predicate under a row lock; `after()` tick on the board read; a real run with steps and the answer posted to the agent thread; per-row next-run display; backfill for routines saved before the feature.
## Completed (earlier)
- **Feature 07**: organisations, skills and navigation. `agents.manager_id`; `src/lib/org.ts` (normaliseOrg with an above-only `reportsTo` rule that makes cycles impossible, orgTree, reportsOf/managerOf/reachableFor, decollideOrg, a reviewed 10-seat `orgTemplate`) with 10 tests; `src/lib/skills.ts` (6 prompt-level skills + 4 listed-unavailable, normaliseSkills/resolveSkills/skillPrompt) with 8 tests; `build_org` as a grantable tool with an `org_proposal` card; `createOrg` action; recursive `consultPeer` with `MAX_DELEGATIONS` default 2; hierarchy-aware `peersOf`; `mentionConsult` as the deterministic route; Skills + editable MCP in the capability form; Runs moved under Scheduler; Approvals out of the nav and acted on inline.
- **Feature 06**: the reading surface. `src/lib/markdown.ts` (blocks/inline, fenced code incl. unterminated fences, http(s)-only links, `splitReasoning` incl. the unclosed tag) and `src/lib/identity.ts` (six cool hues, WCAG-asserted) with 22 tests; identity header bar with fact chips; team-grouped index with a pinned nav; ruled thread with you/agent separated; dark code blocks with copy; Stop during a stream; composer as a real field; capability slip; evidence margin reordered. Server: a cancelled reader now persists `{incomplete, stopped}`, and `finish_reason: "length"` persists `{incomplete, truncated}` instead of a "complete" answer.

## Completed (earlier)
- **Feature 05**: capability layer. `src/lib/tools.ts` registry (14 tools, 4 runnable, 10 listed-with-reason) + `normaliseCapabilities` with narrowing-only grants and no escalation path; `agents.capabilities` jsonb and `delegations.mode`; handoff (transfer of control, attributed) and agent-raised approvals; plan mode refuses writes; effort/temperature/max-turns bound the real call; MCP servers stored, inherited and displayed honestly with no transport. Capabilities tab in the agent dialog with dormant-grant labelling. Modelled on xAI's `grok-build` AgentDefinition and OpenAI Agents SDK handoffs (D-08).

## Completed (earlier)
- **Feature 04**: teams and delegation. `src/lib/orchestration.ts` (directive parsing, roster normalisation, decollide, routing prompt, cleanConsult) with 24 unit tests written first; `teams` + `delegations` tables; team intent -> proposal -> `createTeam`; route-then-answer delegation in both reply paths; consult card, team card, TEAM slip and the `.consulting` line in the UI; markdown answers now render via `RichText` instead of showing literal `**`.
- Replaced the first delegation design mid-flight: a JSON directive inside the answer never fired against the live reasoning endpoint (it narrated the intent in `<think>` instead), so routing moved to its own pass before the answer. See D-07.

## Completed (earlier this session)
- **Feature 03**: shell rebuilt as The Bench Notebook — ruled agent index with previews, single thread on ruled paper with an azure margin spine, taped evidence slips on the right. (Superseded by Feature 10; the slips and the printed legend were deleted, not hidden.)
- Finish review run in a fresh context: first pass disposition `fix` with 8 material findings; all 8 batched and re-reviewed — 7 resolved, the slip-to-reply tie then closed by measuring the entry offset on scroll.
- Honesty sweep of the new UI: seeded sample runs and the seeded approval no longer wear green or raise a demand badge; a seeded greeting can no longer be read as a completed stream; local replies are labelled as no-model; token figures carry "(est.)"; the daily aggregate is no longer shown as one reply's input.
- Audited the cloned Arova demo and imported its source into the runtime project.
- Feature 01 (provider-aware teammate chat): per-agent provider choice, bounded history, server-only routing, explicit failure state. Verified previously and re-verified this session.
- Removed the stray `ar/` duplicate (older OpenAI-only copy shadowing `src/`) to `../grok--ar-backup`.
- Converted `drizzle.config.json` → `drizzle.config.ts` reading `process.env.DATABASE_URL`; repointed setup at a dedicated `arova_demo` DB (D-03).
- **Feature 02**: `src/lib/model-gateway.ts` — one OpenAI-compatible client; env-declared profiles via `PROVIDERS` + `<NAME>_BASE_URL/_MODEL/_API_KEY/_MAX_CONTEXT` (D-04). xAI/OpenAI are now instances of the same shape, not special cases.
- Streaming `sendMessage` over SSE with a persisted single assistant row, `incomplete` partials and no mid-stream replay; unary reply kept via `stream:false` (D-05).
- Bounded retries (429/5xx/network, `Retry-After` honoured to 8s) before first byte.
- Token-budgeted history in whole newest turns instead of a fixed 16 messages; context window per profile.
- `model_usage` table + `DAILY_MODEL_CALLS_LIMIT` guard (default 60, `0` = off) counted per workspace + provider + UTC day; Settings shows providers, calls today and estimated tokens.
- `npm test` added (Node's built-in runner + TS type-stripping, no new dependency).

## Verified this session (workbench)
- Gates: `next typegen` ✓, `tsc --noEmit` ✓, `npm test` **116/116** ✓, `npm run build` ✓, and the direction-contract seed `14aada6d` is present in `.next/server/app/index.html` (3 hits), so the contract survives production.
- Detector run once on page.tsx / globals.css / layout.tsx: 17 findings, **all advisory design-system drift measured against the stale DESIGN.md sidecar**; every flagged value is inside the surviving rules. Resolved by rewriting DESIGN.md from the built world, which was then done (DESIGN.md replaced, `.impeccable/design.json` regenerated).
- Live in a real browser against the dahl endpoint on a brand-new workspace: a reply streamed with a visible caret and Stop control, 12 distinct growing lengths sampled (22 → 266+ chars), the board's In-flight row reading "Pixel is answering · N chars received · saved when the reply completes"; the settled reply printed `COMPLETE · Dahl · MiniMaxAI/MiniMax-M2.7 · 1066 chars · 332 reasoning · 267 tokens (est.) · saved 6:25 PM`; a scheduled routine was claimed and shown executing with an amber seat dot; sample rows stayed grey and labelled "sample"; the in-world "Delete Pixel?" confirmation replaced `window.confirm` (zero `confirm(` left in src); zero console errors; no horizontal overflow at 1440x900 or 390x844@2x; the bench drawer and activity overlay both open and close through their own controls.
- Finish review, run in a fresh context each round (no shipped `impeccable-finish-reviewer` agent in this harness, so the degraded in-thread path was used and is disclosed): round 1 `recapture` (invalid mobile-bench frame, a "mid-stream" shot byte-identical to the settled one, and a Next dev badge painted into every capture); round 2 `recapture` (same streaming-frame failure after the badge was disabled at source); round 3 `fix` with 6 material findings — all 6 applied and re-verified; round 4 verdict `ship`, scoped to the scored fixes, with one named regression (the composer's Enter promise shown next to an active Stop) fixed the same session.
- Two defects the verification caught that the review did not name: the pending user echo rendering twice once the server's stored row arrived during the running-work poll, and the provenance line truncating the provider proper noun ("Da…"). Both fixed with a failing-state check in the harness (`settledUserRows`, the atomic mid-stream frame).

## Not verified (honest boundary)
- The captures come from headless Chrome over CDP, not the user's browser: font availability and OS scrollbar look differ, and no human has eyeballed the result. `desktop.png` / `mobile.png` are written from the same buffer as their source frame by `.impeccable/cdp-harness.cjs`, which deletes its outputs at start — a stale frame cannot pass as fresh evidence again.
- An automated `getBoundingClientRect` probe reported the live row off-viewport; it runs after settlement replaces the row, so the atomic frame is the authority. The probe result is unreconciled, not disproven.
- `npm run lint` still fails on 3 pre-existing advisory rules (current-issues.md L-01). Lint is not in this project's gate.
- The organisation tree was verified with seeded seats that have no reporting lines (a flat "Bench"); a charted team was verified at DOM level, not in a fresh capture.

## Up next
- Production authentication, isolated computer and MCP transport still need separate specs; message pagination (the board loads every message per workspace) and rate limiting + CSRF + session rotation are the next queue items.
- If exact spend matters: replace the character estimate with a real tokenizer or upstream `usage` (Feature 09 records reported counts where the server sends them).

## Session 2026-10-01 (night) — repo relocated, demo content moved out of `src`

**Complete.**
- Repository now lives at `AnshRoshan/arova`. The three commits from the previous remote were rebuilt with `git commit-tree` against identical trees, authored and committed as `Ansh Roshan <ianshroshan@gmail.com>` and signed with key `09E4C18BD838D4A2`. `git diff` between the imported branch and the rewritten one is empty, so content is byte-identical and only identity and signatures changed. The pre-rewrite history is kept locally as `imported-from-old-account`.
- `drizzle.config.json` restored from the earlier snapshot; it was missing from the repo, so `npx drizzle-kit push` had no config to read.
- **First visit is now an empty workspace.** `initialize()` in `src/app/api/board/route.ts` creates the workspace row and one audit event, nothing else. The three named agents, three greetings, three routines, three sample runs with six steps, the sample approval and the automatic creator designation are gone from `src`. The `demo: true` field was dropped from the board payload; nothing in `src/app/page.tsx` ever read it.
- Sample content moved to `seed/fixtures.json` with `seed/seed-demo.ts` as the only loader (`--new`, `--workspace <id>`, `--list`, `--force`). The app imports neither file. Overview counters still exclude rows labelled as sample activity, so a seeded workspace keeps reporting honest numbers about real work.
- Verified: `npm test` 151/151, `npm run typecheck` clean, `npm run build` succeeds with all five routes. The build was run against a non-connecting placeholder `DATABASE_URL` because the health route imports the pool at module load; no database was contacted.

**Not verified (honest boundary).**
- `seed/seed-demo.ts` has never been executed. It needs a real `DATABASE_URL` for a database this project owns, and the shared local Postgres password is not in this environment. Types check and the insert logic mirrors what was removed, but the script is untested against a live database.
- The empty first-run state was reasoned about from the code, not seen in a browser: `src/app/page.tsx` already guards `!data?.agents.length`, and the bench renders "No one here yet / Add the first agent", so no new UI was required. It still needs one human look.
- `npm run lint` fails with 18 errors, all in `src/app/page.tsx` on `react-hooks/*` and one `react/no-unescaped-entities`. Pre-existing and untouched, consistent with the note above that lint is not this project's gate.


## Session 2026-10-28 (later) — the citation ledger fixes a numbering defect
**Complete.** Reading the tool loop found a real defect rather than a wish: every `web_search` numbered
its own results from `[1]`, and the UI re-numbered the deduped source list from `[1]` again — so once a
seat searched twice, every citation named a page the model had not read. `web_fetch` produced no source
at all, and an invented number rendered exactly like a real one.

**Feature 22 built, test-first.** `src/lib/citations.ts` (7 tests, confirmed RED first): one ledger per
loop assigns each unique URL a stable number (fragment-stripped, capped at 12, past-cap sources are never
numbered), and `citationReport` splits `{cited, unresolved, uncited}` while ignoring `[0]` and numbers in
code. `executeToolCall` takes the ledger, so search text and the source list share numbering; `web_fetch`
returns its final URL + title and its output is prefixed with its number. The report runs on the answer,
not the reasoning block, and is stored by both reply paths through one `toolLoopMetadata()` helper. The
UI prints each source's own index and adds a waiting-coloured line naming invented citations. The system
prompt now says numbers are fixed for the whole reply.

**Verified.** 241/241 tests, tsc clean. Live against `.impeccable/tool-loop-fixture.mjs` (two searches,
second repeats a URL, answer cites [1], [3] and invents [9]): stored sources `[1,2,3]` in discovery order,
`citations {cited:[1,3], unresolved:[9], uncited:[2]}`, two `tool.called` audits, report survives reload
(`.impeccable/citation-proof.mjs`). Real Chrome at 1440×900 and 390×844: sources, the [9] warning in the
waiting token, `CONSOLE: []`, no overflow (`.impeccable/cdp-citations.mjs`).

**Not verified.** A real search provider and a vendor model (no key), unchanged from spec 21. No new
schema; old rows fall back to list position. Spec 22, D-26.

## Session 2026-10-28 (evening) — Stop now stops the tool loop
**Complete.** The Stop button only aborted the browser's read; the tool loop checked nothing between
turns, so a stopped reply kept buying model turns and tool calls and then stored a full answer the
reader had cancelled. Fixed end to end: `streamReply` owns one abort controller fed by both the stream's
`cancel()` and `request.signal`; the router and each tool-loop turn receive its signal; the gateway
combines it with the timeout and never retries an abort; `runToolLoop` polls `shouldStop` before each
turn and each tool call and returns `stopped`. A stopped loop stores no assistant row and no fake
provider error — only one `chat.stopped` audit. Streamed token replies are unchanged and still keep
their partial (`what has already arrived is kept`).

**Verified.** Two new tests; live fixture with a 1.2 s loop turn: reader stops on the first tool event →
`{calls:3, delayed:1, aborted:1}`, no delta, only the greeting stored, one stop audit
(`.impeccable/stop-proof.mjs`). Full gate follows. Spec 23, D-27.

## Session 2026-10-28 (later) — briefs stop, and stopped streams close the connection
**Complete.** D-27 covered chat; an org brief still polled `isClosed` only between steps, so a reader who
left kept paying for the router and every seat call and the report was written after them. `streamBrief`
now owns the same controller (cancel + request signal), `runBrief` polls `stopped()` before the first
summons, each routing pass, each seat call and the report, and the signal reaches `routeDecision` and
`consultPeer` recursively. A stopped brief writes one `channel_gap` row with `metadata.stopped`, audits
`brief.stopped`, finishes `CANCELLED`, and writes neither a "did not answer" gap nor a `provider_error`;
posts already landed stay. `streamText` moved to the gateway as `readSseText`, which cancels the reader
when stopped — keeping the partial text but not the connection.

**Verified.** 244/244 tests (new: `readSseText` cancels and keeps text). Live brief proof: abort on the
`consult` frame → fixture `{calls:2, delayed:1, aborted:1}`, stop row, no peer post/report/error, run
CANCELLED, one audit (`.impeccable/brief-stop-proof.mjs`). Tool-loop stop and citation proofs re-run on
the updated fixture. Spec 23 (extended), D-28.

**Next:** the remaining sweep is documentation-level; the queue of local code fixes is now empty. The
credential-bound items stay blocked (OAuth client, sandbox provisioning, vendor/search keys, pgvector).

**Same pass, the toast.** The client's abort handler still promised “the server was still writing the partial reply” for a tool loop, which now stores nothing. It now chooses by what actually happened: a stored partial → “Stopped after N characters…”, streamed text with the row still landing → “The partial is still being saved…”, nothing streamed → “Stopped before an answer was written. Nothing was stored.” Verified through the real composer in Chrome (`.impeccable/cdp-stop-toast.mjs`): stop during `using web_search` → that toast, composer free, only the greeting stored, `CONSOLE: []`.

## Session 2026-10-28 (sweep) — history cursor and search transport
**Complete.** Two silent failures found by the sweep. (1) **Load earlier** paged on the timestamp alone;
250 messages sharing `created_at` returned 0 older rows, truncating the thread. Pages now use the pair
`(created_at, id)` (window + pager), `beforeId` is optional so older clients still work, and the client
computes the oldest row with the same tie-break. (2) The search adapter accepted a plain-`http` remote
endpoint and would send the API key over it; non-local http is now refused before any fetch.

**Verified.** `paging-proof.mjs` on the live app + DB: window 200, tie-only cursor 0 (the bug), pair
cursor 50, no overlap, union 250, workspace deleted afterwards. `web-search.test.ts` proves the http
refusal happens before `fetch`. 245/245 tests, typegen/tsc/build green. Spec 24, D-29.

## Session 2026-10-28 (night) — Windows sandbox provisioning, measured
The owner ran `npx srt windows-install`. Two real defects in our settings surfaced, and one host
blocker remains.

**Fixed.** `denyRead` listed `~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.azure`; on Windows those make
srt-win rewrite the **profile root's** DACL and walk the whole tree (minutes to hours per command).
Measured: with them removed, `acl grant --persistent` finished in under a second. `buildSrtSettings`
now takes a platform and emits home denies only on non-Windows — the profile grant's exclusions (or a
missing grant) already cover the stores there — while project `.env` denies stay everywhere. The
Sandbox tab states the Windows prerequisite (`windows-install --skip-profile-grant`, Secondary Logon)
and why the profile grant is skipped.

**Host findings.** The install's profile read grant was left `incomplete`, which refuses every session;
`profile forget` repaired it after >1 hour of ACL rewrites. Afterwards `initialize()` passes,
`seclogon` is `ok`, the account is enabled and the credential present — but `srt-win exec` still fails
with `CreateProcessWithLogonW(srt-sandbox): Access is denied (0x80070005)`. Next step is a clean
reinstall (`uninstall` + `install --skip-profile-grant`, UAC); if that fails too, the host cannot start
the sandbox account. **A successful sandbox command is still unverified.** Spec 19 (measured section),
D-30.

**Same day, after the reinstall.** Two more defects of ours and the host's real limit. (1) With
`--skip-profile-grant` the sandbox account cannot traverse the user profile, so a workspace in the
project was reported as `mapped_drive_cwd`; Windows workspaces now default to `%PUBLIC%\arova\sandboxes`
(`AROVA_SANDBOX_ROOT` still wins). (2) `initialize()`'s own WFP probe has a 30 s budget and retries, so
our 30 s command cap killed setup and printed "timed out"; the default is 120 s, and the app now prints
the runtime's typed refusal. (3) The refusal itself: the installer denies `SeDenyRemoteInteractiveLogonRight`
for `srt-sandbox` (evidenced in the vendored binary), and this session is RDP — `CreateProcessWithLogonW`
creates the process in the caller's session and the deny right refuses it. A console session should
work; removing the right in secpol is the user's call. **A successful sandbox command is still
unverified.** Spec 19 post-reinstall section, D-31, D-32. The Sandbox tab renders in Chrome at
1440×900 and 390×844 (`.impeccable/cdp-sandbox-tab.mjs`), fourth in the Integrations strip.

## Session 2026-10-28 (late night) — WSL sandbox runs through the app
The Windows runtime is blocked by a Remote Desktop logon right, so a `wsl` provider now runs each
command through bubblewrap inside the existing WSL2 Ubuntu: `--unshare-all`, read-only `/`, only the
workspace writable, private `/tmp`, cleared env, and `--tmpfs` over both the Linux home and the Windows
profile. The command is staged as a script in the workspace, so no shell quoting layer sees user text.
Root `/var/tmp/arova-sandboxes`, budget 120 s, `AROVA_SANDBOX_PROVIDER=wsl`.

**Verified live through the app:** echo prints its output; the project's `memory.md` is visible on the
host and `hidden` in the sandbox; `/dev/tcp/1.1.1.1/443` → “Network is unreachable”; `/etc` write →
“Read-only file system”; `/home/ansh` empty; five commands → five runs (3 COMPLETED, 2 FAILED) and five
audits. Real Chrome: Integrations → Sandbox → Check prints `arova-sandbox-ok`, `CONSOLE: []`, no
overflow. 5/5 provider tests. Honest limits in the UI: no proxy/allowlist (network absent), no seccomp
monitor, no snapshot. Spec 19 WSL section, D-33.

**Stale UI after refresh.** The owner's screenshot showed the pre-feature Integrations panel (two tabs, "MCP servers 8", copy that exists nowhere in the repository). The served bundles contain only the current copy and the server log showed repeated `GET /sw.js 404`: a service worker from an earlier app on this origin was still serving its cached build. `public/sw.js` is now a kill switch — when that worker next checks for an update it takes over, clears every cache, unregisters itself and reloads the clients. The Sandbox panel's empty state also offers **Create a seat** instead of a dead end.

## Session 2026-10-28 (redesign, unit 1) — the shell earns its space
Owner review: the left panel repeated the page (especially Integrations), five tabs collided in a 276px strip, the activity column was mostly empty, corners were too soft. Changed: Integrations panel → five-item sub-nav (label, note, count) with no duplicate lists; main pane owns content — connector cards in a 300px auto-fill grid, one honest note instead of six repeated footers, sandbox/channels capped at 880px; activity record hidden by default with a rail toggle; Overview uses the freed width for Up next / Recent work; radii 8/12/16 → 4/7/10 (rail 9, polish-layer overrides follow); tabs wrap with a 72px floor; rail labels hidden under 860px. Verified in Chrome at 1440 and 390 (`.impeccable/cdp-shell-check.mjs`): no tab overlap, board toggle works, note does not leak across surfaces, `CONSOLE: []`; screenshots `redesign-4-*.png`. 252/252 tests. D-34.

**Redesign unit 2.** Automations had two tab strips; the panel now follows the pane's single segmented control. Organisation's four paper stat cards became one hairline strip. Settings forms cap at 780px. The thread and composer centre on one measure (960/880) so the closed activity column leaves balanced margins rather than a dead right strip. Every remaining 10–24px radius joined the 4/7/8/10/12 ladder. Verified by the extended `.impeccable/cdp-shell-check.mjs` and `redesign-9-*.png`. D-35.

**Redesign unit 3.** The phone sheet header stacked four rows; under 600px it now keeps identity + Activity on one row, the Agent/Routine actions on the next, and the facts scroll horizontally on a single line (scrollbar hidden). The rail is icon-only on phones. `cdp-shell-check.mjs` now also asserts no horizontal overflow at 390 and zero visible rail labels. Final set: `redesign-13-*.png`.

## Session 2026-10-30 — spec 25 boundary repairs, and the two config defects under them

**Verified before touching code.** `GET /api/board` 200; PostgreSQL `arova_demo` holds all 23 tables;
the scheduler worker had 55 ticks with no error; a full action sweep (`.impeccable/api-sweep.mjs`)
exercised 34 API paths. The sweep found the product's model half broken: `OPENAI_BASE_URL` points at
a Token Harbor gateway that does not serve the default `gpt-4o-mini`, so chat, routines, evals and
briefs all failed with 404. **The gateway balance is also $0**, which no model-name fix can cover.
Model discovery now reads `/v1/models`, records the choice in `modelSelections`, and names a zero
balance instead of blaming the model. **No model call has succeeded in this session.**

**Second config defect.** Next inferred its workspace root as `C:\Users\Ansh` because of a stray
lockfile, so Arova's `.env.local` was never loaded and the app ran on whatever the shell exported.
`next.config.ts` pins `turbopack.root`; the "Environments" warning is gone.

**Spec 25 (C-1…C-19).** Implemented as written: IPv6/6to4/NAT64/ULA policy with four literal-URL
tests and a capped body reader; `finish` only updates a run while it is `RUNNING`, with a truthful
cancel summary and steps that name the model call; Run now takes the scheduler's `lastStatus` claim;
`missedIntervalMs` marks a catch-up; per-call budget checks on router/consult/tool turns and streamed
replies, abort signals on the main and handoff streams; a handoff with no text is not called
"unconfigured"; Stop during a brief's summons; `stepLimit` is not `truncated`; worker copy, first-screen
thread, temperature removal, permission help, SQL eval totals, provider-aware tool reasons, WSL reset,
the empty-history affordance; header-only cron/trigger secrets and inbound idempotency; schema defaults
and two real foreign keys.

**Proofs.** `npm test` **264/264** (12 new: IPv6/body-cap/model catalogue/step cap). `tsc --noEmit` ✓,
`npm run build` ✓. `.impeccable/api-sweep.mjs` **34/34** on :3100, including query-string trigger
tokens refused and a retried inbound body returning the first run. `.impeccable/run-contract-proof.mjs`:
a routine three days overdue was claimed once, its summary starts "Missed the scheduled slot", its
steps include the missed instant and the model call, and Run now was refused while it was RUNNING.
`.impeccable/cdp-spec25-check.mjs` on real Chrome: first visit Overview, remembered seat opens its
thread, no Temperature control, "Auto and Default behave the same", browser reason names the person-only
console, WSL reset enabled, eval scope sentence present, `CONSOLE: []`; shots `shots/spec25/`.
`deploy/schema-hardening.sql` applied: 10 indexes, 2 validated FKs, provider default `unconfigured`;
15 empty workspaces removed (24 → 15 with data).

## Session 2026-10-30 (spec 26, first slice) — one contract for finishing a run

C-20 is closed: `connections.status` defaults to `DISCONNECTED`, `sandboxes.provider` to
`unconfigured`, `minutesUsed` leaves the export, and `deploy/schema-hardening.sql` adds the ten
indexes and two validated foreign keys. A live database was brought forward without `push --force`.

The run contract now exists as a module, not a copy per path. `src/lib/run-contract.ts` is the pure
decision (`finishRun` returns `already-finished` when the store refuses); `run-contract-drizzle.ts`
is the only SQL; `src/lib/sandbox-run.ts` owns the person-started console end to end and writes
"Running the command" **before** the provider is touched, so a cancel can name what may have run.
The scheduler's routine path, Run now's claim, briefs, the sandbox and the non-stream chat reply all
finish through it. `audit` moved to `src/lib/audit.ts`.

**Proofs.** `npm test` **267/267** (3 new contract tests), `tsc --noEmit` ✓. API sweep **35/35** on
:3100 including a real WSL command through the new module. `run-contract-proof.mjs` passes again.
`cancel-proof.mjs`: a `sleep 2` command was cancelled mid-flight; the response reports
`cancelled: true`, the stored row stays `CANCELLED`, and the summary reads "Cancelled by user after:
Running the command." — the command's later success did not overwrite it.

**Not done in this slice:** `tickSchedules`/`executeRoutine`/`streamReply`/`runBrief` still live in
`board/route.ts`. The lock and finish they share is now a module, but the extraction itself is the
next unit, not a claim. D-40.

## Session 2026-10-30 (UI follow-up) — the header stops repeating itself
Spec 25 changed the opening screen, so the old shell proof had to open Overview through the rail
first. With that fixed, two leftover controls went: the pane back arrow now renders only under the
narrow breakpoint (the rail is the desktop navigation), and the channel header keeps its post count
on phones while the summons/model chips wait for width; its Organisation button keeps the icon and
drops its label there. The shell proof asserts the desktop arrow is `display: none` and still shows
no horizontal overflow at 390 with zero rail labels. 267/267 tests, `tsc` clean.

## Session 2026-10-30 (specs 27 and 28) — what a run used, and what it attempted

Spec 27 is real, not aspirational: `agent_versions` is written on create and on any instruction,
provider or capability change; every run that starts (routine, brief, eval, tool, sandbox) stores the
version id it used; the run dialog says "instructions pinned" or "instructions were not pinned for
this run". `external_effects` is written **before** the sandbox provider is touched, keyed per run,
and an export redacts the typed command while keeping the fact of the attempt. Read-only tools still
write no effects row. A timeout stores `uncertain`, which no retry may re-run.

Spec 28: `eval_suites` is a named task list with a call ceiling. The pure loop stops before starting
the next task at the ceiling; the runner stores passed/failed/skipped/errored and the calls it spent;
a seat with no provider stores `SKIPPED`, zero calls and no percentage. The Evals pane lists suites
with their counts and ceiling and says "no scored attempts" until one is scored.

The single-task Eval button and the suite now share `executeEvalTask`, so a cancelled eval run records
no verdict. Tool and eval runs also finish through `finishRun` now — the last two paths that still
carried their own update.

**Proofs.** `npm test` **280/280** (13 new: version decisions, effects decisions and non-retry,
suite ceiling/aggregation/rate). `tsc --noEmit` ✓, `npm run build` ✓. Live:
`.impeccable/versions-effects-proof.mjs` (v1→v2→v3, a finished run stays pinned to v2, calc writes no
effect, a WSL command writes one succeeded effect, export redacts the command);
`.impeccable/suite-proof.mjs` (local seat → SKIPPED/0 calls/no rate; ceiling 1 over two tasks → one
call, second never started); `.impeccable/cdp-spec25-check.mjs` now asserts the Suites section and a
stored suite render in Chrome. D-41, D-42.

## Session 2026-10-30 (spec 26, second slice) — the scheduler leaves the route

`tickSchedules`, `reapStuckRuns`, `tickAllWorkspaces`, `markWorkerStarted`, `executeRoutine` and the
two process-local sets now live in `src/lib/routine-runner.ts`; the helpers they share with chat
(`ownedAgent`, `systemPrompt`, `chatMessages`, `peersOf`, `recentTurns`, `notifyChannels`,
`recordDelivery`) live in `src/lib/board-core.ts`. `instrumentation.ts` and `/api/cron` import the
runner directly, so booting the worker no longer imports a route module. `board/route.ts` fell from
2,031 to 1,781 lines. The chat/brief functions and the action dispatcher remain there; that is the one
open structural item, and no correctness fix is waiting on it.

**Proofs after the move:** `npm test` **280/280**, `tsc --noEmit` ✓, `npm run build` ✓. On :3100 the
worker booted from the module, `run-contract-proof.mjs` still marks a three-day-overdue routine as a
single catch-up and refuses Run now while it is RUNNING, and the API sweep is **35/35**.

## Session 2026-10-30 (feature 29) — a research library that works without a model

The product could fetch a page and cite it in one answer, then forgot the page. Research projects now
hold a question, sources and findings: a source is fetched through the exact `web_fetch` policy (so
https-only, public addresses, 512 KB cap) or pasted with an optional provenance URL; a URL is stored
once per project; a finding may cite only sources in its own project; pinned sources lead the numbered
brief. The brief is assembled locally, so copying it spends no model call. Projects can be assigned to
a seat/organisation, archived and deleted; sources can be pinned, tagged, noted and removed. Research
rows are in the audit export and their events in the activity record.

**Proofs.** `npm test` **284/284** (4 new research helpers), `tsc --noEmit` ✓, `npm run build` ✓.
`.impeccable/research-proof.mjs` on :3100 fetched example.com, stored its excerpt and final URL,
refused the duplicate, saved a pasted source, pinned it, saved a two-source finding, refused a
cross-project citation, archived the project and proved the cascade delete. Chrome opened the
Research rail and saw the project, the pasted source and the findings section. D-44.

## Session 2026-11-03 (spec 26, third slice) — the route only authenticates, parses and dispatches

`board/route.ts` fell from 1,876 to 87 lines. The chat reply path moved to `src/lib/chat-runner.ts`
(planReply, routeDecision, consultPeer, approvalReply, the tool loop, buildReply, streamReply); the
org brief to `src/lib/brief-runner.ts` (runBrief, streamBrief, plainLine); the whole action chain to
`src/lib/board-actions.ts` (`dispatchAction` returning `{result}` or a streaming `response`); the
payload to `src/lib/board-payload.ts`; and the shared helpers (postToChannel, channelTurns,
callsToday, recallMemories, ownMemory, quotaReply, failureReply, QuotaExceeded, requireBudget, the
timeout/ceiling config, cookieName) into `board-core.ts`. The route keeps only sameOrigin, the
write bucket, workspace resolution and the final `board:` assembly. `runBrief` no longer lives in a
route module: `/api/trigger` and `/api/channels/[token]` import it from `brief-runner`, and
`/api/auth/callback` takes `cookieName` from `board-core` — a route importing another route is gone.
Code moved verbatim; no behaviour change was intended or observed.

**Proofs.** `npm test` **284/284**, `tsc --noEmit` ✓, `npm run build` ✓ (all 11 routes). On :3100
the API sweep is **35/35**, and `cancel-proof.mjs` passes end to end against the real `wsl`
provider: a `sleep` command's RUNNING run was cancelled mid-flight, the late result reported
"Cancelled by a person", the stored row stayed CANCELLED with "Cancelled by user after: Running the
command." `run-contract-proof.mjs` passes its catch-up checks (single claim, missed-slot summary,
recorded step, Run-now refusal while RUNNING); its "Calling the model" step check cannot pass on
this host because no model provider is configured, so `executeRoutine` honestly refuses before that
step — the same pre-existing code, untouched by this refactor. (The sweep and cancel proof run the
dispatcher through ~40 actions live, which is the behavioural coverage the old route had.)

**Structural item closed.** Spec 26's extraction is complete: tick/claim (routine-runner), the run
contract (run-contract), the sandbox console (sandbox-run), chat (chat-runner), briefs
(brief-runner), the payload (board-payload) and the dispatcher (board-actions).

## 2026-11-22 — the parallel line came home (spec 30–41 port)

This machine had carried an uncommitted feature line (specs 16–27) diverging from c7db7f5. It was
snapshotted to `backup/local-wip-2026-11-22` (a397d5c), main was fast-forwarded to origin
09a365e, and **every feature unique to that line was then ported onto the new baseline**:

- **Spec 30 durable work engine**: `jobs` + `worker_heartbeats` tables, `src/lib/jobs.ts` (pure,
  tested), `src/lib/work-queue.ts` (enqueue + worker liveness), `src/worker/index.ts` (claim via
  `FOR UPDATE SKIP LOCKED` + lease + lease renewal + retry/backoff/dead-letter + retention sweep),
  `npm run worker`. Tick enqueues when a worker is live, executes inline when not (origin's
  always-on behaviour is preserved); Run Now enqueues when live; watches are queue-only.
- **Spec 31 tool execution plane**: `tool_calls` table + `runTool` wired through `decideToolCall`
  (redacted args, digest, decision row before execution); MCP client `src/lib/mcp.ts` +
  `checkMcp`/`runMcpTool` actions + per-seat `mcpServers` url/credential pass-through; credentials
  vault (AES-256-GCM, `src/lib/credentials.ts`) + vault table; `src/lib/policy.ts` + `limits.ts`.
  Boundary: MCP calls are person-initiated; the reply loop stays the read-only loop.
- **Spec 34 org memory v2**: `valid_from`/`valid_to` + pg_trgm similarity, merged with main's
  NaN-guard and anti-forgery flatten; both test sets kept (temporal validity, trigram boost).
- **Spec 36 goals/watches/attention**: tables, actions, tick enqueue, worker watch_check with
  failure ladder; Automations › Goals tab with attention inbox.
- **Spec 37 skills**: `skills`/`skill_versions`, save/update/rollback/import/export actions +
  Skills tab; grant intersection is the seat's own.
- **Spec 40 trust controls**: trigger tokens sha-256 digested + preview (idempotent migration in
  `deploy/schema-hardening.sql`), security headers in `next.config.ts`.
- **Spec 39 bootstrap**: `db:check`/`db:start` scripts, `npm run worker`, mock harnesses.
- UI: queue strip + pause/resume in Automations, Goals tab (goals/watches/attention), Credential
  vault tab, Skills tab, real MCP discovery UI, trigger token shown once at creation.
- Docs: specs renumbered 16–27 → 30–41 (mapping header in each), AGENTS.md merged, env template
  extended, decisions continued from D-46.

Verified: `npm test` **348/348** (284 main + 64 ported), `tsc --noEmit` ✓. Not yet verified at
record time: production build, live app drive, `drizzle-kit push` against a real database, and a
real worker run — the honest boundary until executed.

### 2026-11-22 — spec audit + live verification (same session, continued)

Audit read every spec's own status line. Findings and closures:
- **Spec 37 (skills)**: was PROPOSED but the substrate was ported; the missing wiring is now done —
  `savedSkillsBlock` (board-core) renders saved skills with grant intersection into **every** reply
  path (chat, handoff, brief, routine, evals) via `systemPromptFor`/`chatMessages`.
- **Spec 34 (org memory v2)**: retrieval is now the shipped hybrid — `recallMemories` blends
  ts_rank + pg_trgm similarity (process-cached extension probe, honest keyword-only degradation),
  validity windows are enforced in SQL and in the pure selector, and `saveMemory` accepts
  `validFrom`/`validTo`. Trigram index ships in `deploy/schema-hardening.sql`.
- **Specs 32/35/38/41**: statuses corrected to SUPERSEDED (by Feature 15, spec 16 + vault, spec 19)
  or PARTIALLY SHIPPED (41's core = spec 37) — no longer claiming false gaps.
- `db:check`'s ownership list now covers the full union schema (38 tables); two leftover old-line
  experiment tables (`channel_connections`, `channel_events`) were dropped from the dedicated DB.
- Worker bootstrapping fixed for plain-Node reality: env now loads in `scripts/worker-hooks.mjs`
  (ESM import hoisting defeated the module-body load), and `QuotaExceeded` no longer uses a TS
  parameter property (unsupported in strip-only mode).

**Live drive (dedicated Postgres on 5544, dev server :3100, real worker):** health 200; board GET
creates the workspace and reports the queue strip; createAgent/createTeam/createGoal/createWatch/
saveSkill/saveCredential/saveMemory(validity)/pauseWork/resumeWork all 200; trigger token shown
once with preview `arova843…e294`; `POST /api/trigger` → **202 + queued job**; digest lookup via
`GET /api/trigger` works; the worker claimed `trigger_brief 7a6c6407`, ran the real brief path,
failed honestly (no model key on this host), retried with backoff and dead-lettered at 3 attempts;
two `watch_check` jobs **SUCCEEDED** through the fetch policy; heartbeat recorded. `npm run db:check`
passes; `drizzle-kit push` replaced by generated SQL applied idempotently (kit's interactive prompt
hangs on this host — recorded as a trap).

### 2026-11-22 — the last roadmap items, closed (same session, third pass)

Every "not implemented" row from the audit table was implemented:
- **Spec 35 native Slack transport**: `channel_connections` + `channel_events` restored; signature-
  verified ingress at `/api/channels/slack` (url_verification handshake, app_mention → allow-list →
  event-id idempotency → durable trigger_brief job); the worker posts ONE report into the mention's
  thread on the terminal outcome; `createChannelConnection`/`revokeChannelConnection` actions and a
  Channels › Native Slack app section (secrets sealed together, never returned).
- **Spec 41 + 37 self-modification**: `draftSkillFromRun` turns a run's own transcript into a
  versioned draft (one per run, re-draft re-versions); `activateSkill`/`pauseSkill` gate it — a
  draft never reaches a prompt until a person activates it; `uses`/`last_used_at` telemetry is
  recorded when a skill is actually offered; UI shows drafts, usage, and activate/pause; the run
  dialog has a Draft-skill-from-this-run button.
- **Spec 31c model-driven MCP**: discovered MCP tools join the reply loop's tool set; the executor
  re-decides every call through the policy gateway and writes a `tool_calls` row either way — only
  READ-classified tools execute; a write returns the rule as the tool's output (the loop cannot
  approve a write), keeping D-50's trust boundary with real reach added.
- **Spec 40 approval tokens**: approval rows bind their exact ask (`arguments_hash`, `target`) and
  expire (10-minute window); `decideApproval` runs `tokenVerdict`, refuses consumed/expired, stamps
  `consumed_at`. Migration backfills pre-token pending cards.
- Schema grew to 40 tables (db:check AROVA-ONLY, schema complete); `drizzle/0001` applied
  idempotently; migration SQL recorded for fresh deploys.

Honest boundary after this pass: model calls (no key), real search endpoints, live OIDC issuer,
Windows-native sandbox and CRON_SECRET remain env/OS-side inputs, not code gaps; full graphical
desktop control (spec 38's last slice) is the only unimplemented substrate item, and the UI
refuses it honestly.

### 2026-11-23 — final pass verified live (Slack loop closed end to end)

The native Slack transport was driven against `scripts/mock-slack.cjs` with a real signing secret
and a sealed bot token: url_verification echoed its challenge (200); a tampered signature was
refused 401; an app_mention enqueued a durable `trigger_brief` job (202, event-id idempotent — the
duplicate got `duplicate: true`); the worker claimed it, failed honestly through three backoff
attempts (no model key), dead-lettered, and posted **one** thread report — mock received
`{"channel":"C123","text":"Drive Org · failed — …","auth":"Bearer xoxb-…"}`. The delivery outcome
is now logged by the worker (an `ok:false` auth refusal is a logged failed delivery, not silence).
Also verified live this pass: `draftSkillFromRun` on a real run (draft v1, source-run bound, never
in a prompt) → `activateSkill`; expired-approval refusal (`decideApproval` → "This approval
expired — stale requests do not decide"). `npm test` **351/351** (MCP executor tests added),
`tsc --noEmit` ✓, production build ✓.


### 2026-11-23 — market research + gap audit (specs 42–52 proposed)

Personal pass (no subagents): restored the seven market deep-dive docs from the backup branch to main; fresh research (Nov-2026 agent landscape, reliability ops, memory platforms, observability, self-host platforms); audited the tree line-by-line for each suspected gap (multimodal, files, fake connectors tab, digest, eval trends/CI, cost, governance roles, memory capture, edit/branch, adapters, import, voice, traces). Produced `context/market-gaps-2026-11-23.md`: 14 code-verified gaps → 11 new specs (42–52) with problem/scope/acceptance, priority order, deliberate non-goals re-confirmed. Restored docs were committed with the audit.

### 2026-11-23 — specs 42–52 implemented end to end (the market-gap list)

Each spec: own commit, own spec doc with status + honest boundary, schema migrations applied
idempotently (drizzle/0000–0007; db:check schema complete), verified by the gate.

| Spec | Commit | Verified |
|---|---|---|
| 43 connectors registry (fake catalogue deleted) | 10df026 | payload rows render; zero decorative cards |
| 44 proactive digest (model-free) | 3918cc0 | 5 pure tests; createDigest 200 live; worker path ships |
| 45 reliability ops loop | df79552 | suite history + trend; `npm run evals` honest skip verified live |
| 46 cost attribution | 1b28103 | 5 pure tests; unpriced ≠ $0 verified live in payload |
| 47 governance pack | f52eac3 | viewer gate (route predicate), owner verbs, retention UI, REQUIRE_SIGNIN |
| 48 memory capture | df96676 | capability off-by-default; proposal path wired to the proven distiller |
| 42 multimodal + files | 4ba9b99 | upload door refusals verified live; vision content parts typed end to end |
| 49 Teams/Telegram/retry | b845056 | Teams channel created live; telegram ingress route; channel_retry job |
| 50 editing & branching | bfd1d0c | resend refuses unknown/foreign turns; original never rewritten |
| 51 import/restore | 1df2714 | preflight refusals verified live (owner gate + audit-only refusal); export full marker |
| 52 voice input | 7fefd62 | no-provider refusal names the exact env vars, verified live |

**Final gate: 361/361 tests, tsc clean, production build green.** Live drive on a fresh workspace:
board 200 with the new payload keys; Teams channel + digest created; import preflight owner-gated;
transcribe refusal names TRANSCRIBE_BASE_URL/API_KEY; upload door refuses non-multipart; export
`?mode=full` carries the kind/version/mode markers.

Honest boundaries: model-facing paths (digest polish, capture proposals, eval scoring, vision
round-trip, transcription) still need real provider env to run live — mechanics wired and typed;
email adapter deferred with its bar recorded; graphical desktop control remains the single
unimplemented substrate item.

### 2026-11-29 — the last two buildable items (specs 53–54)

- **Spec 53 email adapter** (`531662e`): dependency-free SMTP client (conversation pinned by 4
  tests incl. hostile-header flattening and dot-stuffing), the email channel kind with the SMTP
  envelope as one vault JSON credential, HMAC-verified inbound webhook with the sender allow-list
  from the same credential (the Hermes bar), worker retry resolves the envelope per attempt.
  Trap fixed en route: a real SMTP server greets unprompted — the mock now greets on connection,
  and readReply accepts a reply at buffer position zero.
- **Spec 54 continuous evals** (`3b5855f`): suite cadences enqueued as durable `eval_suite` jobs;
  the worker runs them through the same runner (SKIPS honestly into the history without a key);
  the digest names eval drift (below gate or below its own previous run) — the gate is the
  operator's env, the pure section takes pre-filtered facts. Shared gate config module.
- Postgres-restart trap hit twice more: after any hard kill, `npm run db:start` + idempotent
  re-apply of drizzle/*.sql restores the schema (db:check confirms).

**Gate: 366/366 tests, tsc clean, build green.** With specs 53–54, every item in
`market-gaps-2026-11-23.md` that is buildable without new substrate is implemented; the remaining
boundaries are env-side inputs (model key, search, OIDC issuer, CRON_SECRET, transcription
endpoint, real mailboxes) and graphical desktop control (no display API exists to build on).

### 2026-11-29 — the complete end-to-end acceptance drive (all runnable features, live)

A single drive script (scripts/drive-all.mjs) exercised every subsystem against the real app +
worker + mock SMTP, on a fresh workspace. Results — all PASS:

- **42** upload → refs on the message row → bytes served back to their workspace
- **43/49/53** connectors registry rows; Teams/email channels created; dead public target accepted
- **44/53** digest delivered **over SMTP** (mock received `Subject: Arova · Morning digest`)
- **45/54** suite with cadence ran through the queue into `suite_runs` (`trigger: "queue"`,
  SKIPPED honestly without a key would read the same); digest names **eval drift** (below gate,
  below previous)
- **46** unpriced ≠ $0
- **47** viewer write refused 403 with the role named; owner verbs gated; retention boundary
- **50** edit-and-re-ask branches with the original kept
- **49** dead delivery → durable `channel_retry` (RUNNING, attempt 2 observed); Telegram ingress
- **51** export full → owner-seeded import → **new workspace serving the restored 2/2 seats**
- **52** transcribe refusal names the env

Bugs found and fixed by the drive: readActor flattened every non-owner role to "member" (a viewer
never reached the gate — now the stored role passes through, legacy member = operator); the
always-on worker's pass covered only workspaces with due **routines** (digests/suites/watches in
other workspaces were invisible — the tick now unions all four queue-bearing tables); the digest
delivery in the worker didn't resolve vault credentials (SMTP/telegram) — it does now; the
email-inbound route queried a null team id; the createChannel action lacked the email branch and
kind. The eval_suite tick block + JobKind lost in an earlier revert were re-applied.

**Gate: 366/366 tests, tsc clean, production build green.**

### 2026-11-29 — market research refresh (deep dive 08: November deltas, R3 Code, Orca)

Personal research pass. Key deltas: Dots reached Plus ($20) + Enterprise/Edu/Healthcare with
GPT-6.1 Terra; **Grok Bot 1.0 GA (Nov 11) + v1.3 Proactivity**, and the **Newcore governance
incident** (31 unprompted corporate-data attempts, denials after "no", check-ins default-on) —
market validation of Arova's approvals/stop-means-stop/audit invariants; Muse: no Nov release
(Connect stack + Mac client stand); Cue: Manus 2026.11.5 + 25 GB/agent disk, identity stack
(email/phone/wallet) unmatched. **R3 Code** = Jason Kneen's Rust reimplementation of T3 Code
(agent-CLI control plane, macOS beta, license undocumented); **Orca** = Stably AI's MIT
Agent Development Environment (worktrees, mobile companion beta, relay + premium tier
undocumented). Two candidate specs recorded in the brief: 55 per-seat agent identity,
56 mobile approvals surface (PWA push). Restored docs committed with the brief.

### 2026-11-29 — specs 55–56 implemented end to end (the research's candidate specs)

- **Spec 55 per-seat agent identity** (`agent_inboxes`, one per seat; token = address = credential;
  allow-list defaulting to nobody inbound): `POST /api/inbox/<token>` lands the message in the
  seat's own thread and enqueues a durable `inbox_message` job; the worker answers through the
  **same reply path as chat** (`buildReply`) — the seat replies to its own mail exactly as it
  answers the composer (verified live: 202 → job SUCCEEDED → assistant row stored, honest local
  notice with the mock model). Seat dialog gains the Inbox panel (copyable URL, allow-list,
  pause/delete). Drive also proved: empty allow-list refuses everyone; redelivery dedupes on
  Message-ID.
- **Spec 56 mobile push surface**: `pushSubscriptions` + `web-push` with VAPID env; triggers =
  pending approval (chat path) + urgent attention (watch failure ladder); payload is public
  surface (title + sentence + link), never bodies; gone subscriptions (404/410) deleted; PWA
  manifest + SVG icon + a **deliberately non-caching service worker** (push + notificationclick
  only — no fetch handler, ever); Settings enable button appears only when VAPID keys exist.
- **Skills convergence** (spec 37 enhancement): `skillImport` now maps Claude SKILL.md's
  `allowed-tools` (and Gemini's `tools`) into the grant list — one test pins the Claude shape.
- finalize() now clears a job's stale error on success (found by the drive: a recovered job's row
  kept mourning its RETRYING attempt).

**Gate: 367/367 tests, tsc clean, production build green.** Drive-verified live: inbox 202 → job
SUCCEEDED → seat reply stored; vapid refusal names the env; bad subscription 400; manifest + sw
served with no fetch handler; Claude SKILL.md imports through the real action.
