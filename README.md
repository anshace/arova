# Arova

Arova is a self-hosted agent workspace for chat, teams, delegation, scheduled routines and approval-aware tools, built with Next.js, PostgreSQL, Drizzle ORM, and Tailwind CSS.

## First try: local Docker demo

For a **fresh checkout** on your own Linux/macOS or WSL2 computer with a current Docker Engine (28+), Docker Compose 2.24.4+, Bash and OpenSSL. This example binds the app only to IPv4 loopback, preserves the database and uploaded files, and leaves the in-process routine clock, the durable queue worker and the native sandbox off. It requires no model key or identity provider. It is an anonymous local demo, **not** a production or shared-user deployment; do not forward the port or expose it to a network. Avoid configuring scheduled work in this demo.

Check `docker context show` first: use your own local engine, not a remote/shared Docker host. From the repository root in a clean terminal, create a private local configuration and a new attachment directory outside the checkout. The generated project name separates this demo's database volume from existing stacks. Do not use this setup to modify an existing installation.

```bash
(
  set -eu
  umask 077
  if [ -e .env ] || [ -L .env ]; then
    echo "Existing .env: stop and follow the upgrade guide instead." >&2
    exit 1
  fi
  project="arova-quickstart-$(openssl rand -hex 8)"
  password="$(openssl rand -hex 32)"
  attachments="$HOME/$project-attachments"
  mkdir -m 700 "$attachments"
  set -C
  printf 'COMPOSE_PROJECT_NAME=%s\nPOSTGRES_PASSWORD=%s\nAROVA_ATTACHMENTS_DIR="%s"\n' \
    "$project" "$password" "$attachments" > .env
)
```

If any command fails, stop rather than continuing. The generated database password is URI-safe and unique; keep `.env` private. To avoid inherited shell settings overriding these generated values, clear the relevant Compose variables before starting:

```bash
unset COMPOSE_PROJECT_NAME COMPOSE_PROFILES POSTGRES_PASSWORD AROVA_ATTACHMENTS_DIR
docker compose --env-file .env -f deploy/docker-compose.yml \
  -f deploy/docker-compose.attachments.yml -f deploy/docker-compose.local.yml config --quiet
docker compose --env-file .env -f deploy/docker-compose.yml \
  -f deploy/docker-compose.attachments.yml -f deploy/docker-compose.local.yml up -d --build --wait db app
```

Open **http://127.0.0.1:3000**. Create a first agent and send a harmless message: with no model configured, you should see an explicit local-mode notice, not a provider-generated answer. The first build can take several minutes. If startup fails, inspect `docker compose` service status using the same three files and the same `.env`; do not remove the database volume or attachment directory to troubleshoot.

When finished, stop and remove this demo's containers and network without deleting its data (from the same checkout):

```bash
unset COMPOSE_PROJECT_NAME COMPOSE_PROFILES POSTGRES_PASSWORD AROVA_ATTACHMENTS_DIR
docker compose --env-file .env -f deploy/docker-compose.yml \
  -f deploy/docker-compose.attachments.yml -f deploy/docker-compose.local.yml down
```

Keep the same `.env`, attachment directory and Compose files for the next start; never add `--volumes` to that command if you want to preserve the database. To set up real model access, authenticated HTTPS hosting, automatic routines, or the separately enabled worker, follow the [installation checks](#installation-checklist-configured-is-not-verified), [24/7 deployment and upgrade guide](docs/ALWAYS-ON.md), [attachment storage guide](docs/ATTACHMENT-STORAGE.md) and [release candidate checklist](docs/RELEASE-CHECKLIST.md). Do not use the local-only overlay for a production deployment.

## Run locally

1. Use Node.js 22 (the version tested in CI and used by Docker) and a dedicated PostgreSQL database. Copy `.env.example` to `.env.local` and set `DATABASE_URL` to that database. On the documented Windows development host, `npm run db:start` starts an already initialized local PostgreSQL 18 instance on port 5544; other hosts need their own provisioned database.
2. Run `npm ci`, then `npm run db:check`. The check must confirm an empty or Arova-owned database before proceeding.
3. For a **new, empty development database only**, run `npx drizzle-kit push` without `--force`. For an existing installation, follow the backup-first schema upgrade guidance in [Running Arova 24/7](docs/ALWAYS-ON.md).
4. Run `npm run dev` and open `http://localhost:3000`.

First visit creates an empty personal workspace. You add the first agent yourself, and every number on the overview is then something you did. Agent creation/editing/pausing/deletion, persisted chat, natural-language routine proposals, routine creation/toggling/deletion, manual run requests, run cancellation, approval decisions, timezone changes, and audit events are backed by PostgreSQL.

## Installation checklist: configured is not verified

Start with a private development workspace and enable only the integrations you need.

Run `npm run doctor` for a read-only local configuration inventory. It reads the process environment, `.env.local` and `.env` (in that precedence), without printing values, connecting to the database, contacting providers or starting workers. Use `npm run doctor -- --env-only` to skip local files, or run `npm run --silent doctor -- --json` for machine-readable output without npm's banner. A missing/malformed required database configuration or an impossible required-sign-in configuration returns exit 1; exit 0 only means there is no such local blocker, not that the app is production-ready.

Doctor reports separate `model` and `model-auto` checks: the first inventories whether any provider has syntactically complete local configuration, while the second follows the actual automatic profile priority. Auto can select an incomplete earlier profile even when a later profile is complete. Neither check establishes a live provider connection or checks a specific seat's selected model.

Doctor also reports `queue-config` separately from the runtime-only `queue-worker` check. It uses the durable worker's startup parser and reports only the invalid setting's name, supported range and default. An incomplete queue configuration refuses worker startup and must be corrected before enabling queued work. Since the separate worker is opt-in, this is not a required web configuration blocker; exit 0 does not establish queue readiness.

For required sign-in, Doctor also checks whether first-owner bootstrap and a new-operator allowlist are configured. It reports only states and valid/invalid entry counts, never addresses. Missing or malformed bootstrap configuration is a warning for a fresh or ownerless installation, not proof that an existing owner cannot sign in. An empty operator allowlist can be intentional (no new operator enrollment); invalid entries require correction before new operators can enroll. Doctor does not inspect existing memberships or perform a sign-in.

A configured flag, a saved connection, or a selected provider means the prerequisites have been entered; it does **not** prove successful authentication, a reachable endpoint, or a completed action. The following checks use the real UI or entry points. Run network/delivery checks only against accounts and test destinations you control.

| Capability | Setup prerequisite | Evidence that works |
|---|---|---|
| Database | `DATABASE_URL` points to a dedicated, initialized PostgreSQL database | `npm run db:check` reports ownership; `GET /api/health` checks connectivity; `GET /api/ready` checks declared table/column visibility. Verify migrations and constraints and load a staged workspace; none of these checks alone proves full data or integration integrity. |
| Model chat | `XAI_API_KEY` or `OPENAI_API_KEY`, or a configured custom profile (see below) | Select a provider for a test agent, send a harmless prompt, and confirm the provider-backed answer and persisted thread. Local-mode replies are not model verification. |
| Sign-in | `AUTH_PROVIDERS` and the named client credentials/issuer; use `REQUIRE_SIGNIN=1` to require sign-in to the board | Complete a real OIDC sign-in and sign-out; test the owner/operator/viewer permissions and removed-member denial in a test workspace. A sign-in button is not proof of a working identity provider. |
| Routine clock and durable work | App remains running or an authenticated outside clock; run a separate durable worker (`npm run worker`, or the Compose `worker` profile described below) for queued work | Automations → 24/7 confirms a recent clock beat and live queue worker; observe one scheduled run through its terminal record. A beat alone does not mean the model call succeeded. |
| Secret vault | A valid 64-hex-character `CREDENTIAL_ENCRYPTION_KEY` (32 bytes) | Save a temporary test credential; test the intended integration separately. A key-presence indicator is not a validity or decryption test. |
| Public web search | `SEARCH_PROVIDER`, endpoint where required, provider key where required, and the seat's `web_fetch` grant/Tool loop | The answer includes actual search results and citable source URLs; no search result is fabricated by configuration alone. |
| MCP | Per-seat streamable HTTP server URL and optional vault-label credential | Integrations → MCP → Discover tools shows the server's actual response. Test one harmless read tool and inspect its call record; discovery alone is not a tool execution. |
| Delivery channels | Saved webhook/app/bot/SMTP settings with the appropriate credential, a valid vault key shared by app and worker for encrypted destinations, and a test destination | Send a test delivery explicitly; inspect the delivery ledger. For inbound workflows, check the accepted job/run and its recorded terminal outcome separately. |
| Shell sandbox | `AROVA_SANDBOX_PROVIDER=local-os` or `wsl` plus the required host runtime | Run a harmless command in Integrations → Sandbox and inspect its result. Host-kernel isolation is not a public multi-tenant boundary. |
| Push and microphone | Both `PUSH_VAPID_PUBLIC_KEY` and `PUSH_VAPID_PRIVATE_KEY`; separately `TRANSCRIBE_BASE_URL` and `TRANSCRIBE_API_KEY` for transcription | Enable a test browser subscription and observe a delivery; for microphone, obtain a transcript from a short test clip. Configuration alone verifies neither service. |

Never paste real keys, vault entries, connection URLs with credentials, inbound tokens, or environment files into chat, logs, issue reports, or commits.

### Sign-in configuration

OIDC sign-in, workspace memberships and revocable sessions are implemented. Google is the built-in preset; another OIDC issuer is configured by naming it in `AUTH_PROVIDERS` and setting `<NAME>_CLIENT_ID`, `<NAME>_CLIENT_SECRET`, and `<NAME>_ISSUER` (HTTPS; issuer discovery is at runtime). For Google, set `AUTH_PROVIDERS=google`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`; its issuer is preset. Register your installation's exact `/api/auth/callback` URL with the identity provider.

Set `REQUIRE_SIGNIN=1` only after arranging a valid identity provider, and use HTTPS in production. The board refuses anonymous access when sign-in is required. With sign-in enforcement off, the anonymous workspace cookie is a demo identity, not authenticated user access. Sign-in is distinct from granting access to Gmail, GitHub, Slack, or other account data.

## Running 24/7

A routine can fire from the built-in scheduler (`SCHEDULER_WORKER=off` disables it) or an outside clock calling `POST /api/cron` with `Authorization: Bearer $CRON_SECRET`. The clock claims due work; the separate durable queue worker (`npm run worker`) executes queued jobs. Routine execution may fall back to inline when no queue worker is live, but watches, digests, continuous evals, queued trigger/inbox jobs and delivery retries require a worker. The control room separates clock beats from worker heartbeats. On Compose, the queue service is opt-in with the `worker` profile; follow the schema, retention and upgrade checks before enabling it on an existing installation. See [Running Arova 24/7](docs/ALWAYS-ON.md) for exact activation and shutdown commands.

## Sample content (optional, and never automatic)

A demo, a screenshot session or a walkthrough may want three agents and some history. That content lives in `seed/fixtures.json` and is inserted by a script the app never imports:

```bash
DATABASE_URL=... node seed/seed-demo.ts            # fills the most recent workspace
DATABASE_URL=... node seed/seed-demo.ts --new      # creates "Demo workspace" and fills it
DATABASE_URL=... node seed/seed-demo.ts --list     # show workspaces and their ids
```

It refuses to seed a workspace that already has agents unless you pass `--force`. Seeded runs are labelled as sample activity and are excluded from the overview counters, so a seeded workspace still reports honest numbers about real work.

## Model providers (Grok, OpenAI, or any compatible endpoint)

Every provider is the same thing: a server that answers `POST {base}/chat/completions`. Grok/xAI and OpenAI ship as built-ins; anything else is configuration, not code.

```bash
PROVIDERS=dahl
DAHL_BASE_URL=https://inference.dahl.global/v1   # API root, or the full completions URL
DAHL_MODEL=MiniMaxAI/MiniMax-M2.7
DAHL_API_KEY=...                                  # server-side only; never sent to the browser
DAHL_MAX_CONTEXT=32000                            # optional: caps history per request
```

`PROVIDERS` takes space- or comma-separated names; a name's variables use its uppercased form (`ollama-local` → `OLLAMA_LOCAL_*`). Set `DAILY_MODEL_CALLS_LIMIT` for a per-workspace, per-provider, per-day budget (`0` disables; absent is 60).

### Runbook: add an endpoint

1. `cp .env.example .env.local` if you have no `.env.local` yet. Next.js loads `.env.local` automatically and git keeps it out of commits.
2. Open `.env.local` and append the four lines above with your real values.
3. Restart the server — env vars are read at request time, but the running process captured the ones it started with. `npm run dev` picks them up on the next request; a production `npm start` needs a real restart.
4. Open any agent → **Settings** → *Chat model*. If the profile is missing, check `PROVIDERS` and the name/prefix. "Not configured" means a built-in profile lacks its key, or a custom profile lacks at least one of `<NAME>_BASE_URL`, `<NAME>_MODEL` and `<NAME>_API_KEY`.
5. Select it, save, and send a harmless test prompt; confirm the reply states its provider and persists after refresh. The configured indicator checks local prerequisites only, not endpoint or credential validity.
6. A saved provider failure names the upstream status where available. `401` commonly means authorization failed; `404` may mean the URL or model is wrong. A timeout means the request did not finish within the configured limit. Fix the configuration privately and restart before retrying; do not print or share keys.

The model-profile board payload contains provider metadata, not the API key or base URL. Use HTTPS for remote endpoints. Plain HTTP is suitable only for controlled local development where you trust the connection.

Without any configured provider, chat saves your message and returns an explicit local-mode notice. Routine proposals can work with no key. Chat can use the bounded read-only tool loop and per-seat MCP tools described below; there is no model-driven desktop, GUI, or host shell.

The shared adapter uses Chat Completions. It does not imply support for every vendor-specific agent or Responses API feature.

Project guidance and handoff live in `AGENTS.md`, `memory.md`, and `context/`, scaffolded from [project-context-system](https://github.com/AnshRoshan/project-context-system).

## Agent capabilities

Each agent has a **Capabilities** tab in its settings: which tools it holds, its permission mode, which teammates it may consult or hand off to, its effort and output budget, and any MCP servers it is configured with.

The registry distinguishes implemented tools from unavailable ones. Delegation and workspace proposals, local calculation/clock/JSON/checksum, and public HTTPS fetch are implemented. Search and MCP depend on deployment/seat configuration; a grant alone does not create a connector or computer. Removing a grant restricts the tools exposed to the agent. With **Tool loop** off (the default), local tools and fetch run from the Integrations console; enabling it allows bounded model-selected read calls.

`permissionMode: plan` refuses the agent's write actions. For MCP, configure a trusted streamable HTTP endpoint in Agent → Capabilities, optionally pointing the credential field at a vault label (not a secret). Integrations → MCP discovers reachable servers and classifies their tools from server annotations. Unannotated tools are treated as writes; discovery is not proof the tool is safe. Stateless HTTP is the default. The person-triggered Tools integration may use a [short-lived, scoped HTTP session](docs/MCP-SESSIONS.md); model-selected calls remain stateless. Cross-turn sessions and stdio are not supported. Both the person-triggered MCP path and model tool loop use the policy gateway; a call requiring approval is recorded/refused, not executed by approving a general chat request.

## Teams and delegation

Ask an agent to build a team — "create a product agency for a fitness app" — and it proposes a roster of 2-4 named specialists. **Nothing is created until you press Create team.** The roster comes from the configured model, or from a built-in set of team shapes when no key is configured, and name clashes with existing agents are resolved by renaming rather than dropping.

Once agents share a team, the one answering you can consult a teammate. A separate routing pass decides, before the answer is written, whether a teammate's specialism beats the asker's own; if you name a teammate, that request wins. When it consults, you see a "Meridian consulted Scout" card with the exact question asked and the teammate's full answer, and the reply is recorded in `delegations`.

A consulted answer costs three model calls — routing, the peer, then the integrating answer — so `MAX_DELEGATIONS` caps hops (default 1, `0` turns delegation off). Every call counts against the daily budget.

Delegation itself is model-to-model; it does not confer access to accounts, a browser, or external systems. Separate connectors/channels and per-seat grants determine the actual available capabilities.

## Channels

In Integrations → Channels, configure an HTTPS webhook, Slack or Teams webhook delivery, Telegram bot, or SMTP email delivery. Token/SMTP credentials can be stored in the AES-GCM vault. New generic, Slack and Teams webhook URLs are encrypted with a valid `CREDENTIAL_ENCRYPTION_KEY`; when `REQUIRE_SIGNIN=1`, new registrations refuse missing or malformed keys. The local demo without a key retains plaintext compatibility (a malformed supplied key still refuses), and previously saved plaintext URLs are **not** silently migrated. The app and delivery workers must use the same key. The board shows redacted targets, not decrypted URLs. Review [webhook credential storage and legacy migration](docs/CHANNEL-CREDENTIALS.md) before operating with real credentials. Test delivery explicitly to a controlled destination; the ledger records attempted delivery rather than claiming success on configuration.

An organisation's generic token URL (`POST /api/channels/<token>` with `{"text":"…"}` or a form field named `text`) runs the same brief as the browser with a 60-second cooldown. Workspace-wide channels are outbound only. Native Slack app mentions, Telegram ingress and normalized email ingress also exist; they need the corresponding app/bot/mail setup and queue worker. Slack Events API and normalized email adapters accept up to 1 MiB of JSON wire body for text envelopes (not attachment uploads); signatures use the exact received bytes. Invalid envelopes are refused with 400 and oversized bodies with 413. Authenticated trigger, seat inbox and generic channel text POSTs share the 1 MiB body cap; the generic channel still accepts JSON, URL-encoded and multipart text fields. Teams delivery does not imply a native Teams inbound adapter. An agent's own Inbox is a tokenized inbound webhook, not a provisioned mailbox; its sender allow-list defaults to nobody. Inbound 202/queued is acceptance, not a completed answer. Delivery failures are logged, and retryable errors may be retried by the durable worker.

For normalized email, supply the provider's nonempty `messageId` to deduplicate retries. The channel-scoped idempotency key must fit 200 string units (a UUID channel allows up to 157 UTF-16 code units for `messageId`); invalid or overlong identifiers return 400 rather than truncating. If `messageId` is absent or null, each accepted request is a distinct delivery and cannot be deduplicated on retry.

## Local OS sandbox (opt-in)

The default root install and Docker app/worker image do **not** install the optional host-native `@anthropic-ai/sandbox-runtime`. To enable **`AROVA_SANDBOX_PROVIDER=local-os`**, install the pinned, separately locked package from the repository root on the native server host:

```bash
npm ci --prefix sandbox-host
# Alternatively, with Bun:
# bun install --cwd sandbox-host --frozen-lockfile
```

Then configure the provider and restart. Existing native local-os installations should install this separate package **before their next root `npm ci`**: the old root-local CLI remains a compatibility fallback, but a clean root install no longer includes it. An existing or vendor-supported global installation can instead use `AROVA_SRT_CLI` pointing to the absolute `dist/cli.js` file (not a shell or `.cmd` shim). Arova tries that valid explicit path first, then the pinned host package, then the legacy root path. The WSL provider does not use this package.

This shell/files tier uses native OS isolation: macOS Seatbelt, Linux/WSL2 `bubblewrap`, or a dedicated Windows user + WFP filters. It is not an independent Docker/VM or public multi-tenant boundary. The default image intentionally excludes the native host installation.

- **Integrations → Sandbox** is the console. It shows the provider's capabilities, runs one command at a time as a selected seat, and stores every attempt as a real run + step + audit event. It refuses with the exact reason instead of pretending. Both shell providers retain at most 20,000 decoded UTF-16 units per stdout/stderr stream, drain excess output, and display a combined prefix capped at 20,000 units plus a truncation notice and bounded runner diagnostics (such as timeouts); the workspace state and recent sandbox runs are listed; Reset deletes only the per-agent workspace (runs/audit stay).
- **Capabilities:** `pty` and a persistent per-agent workspace; **no** graphical desktop, browser stream, snapshot, resume or takeover.
- **Policy:** filesystem writes only to the agent workspace; `.env`, `.env.local`, `~/.ssh`, cloud credential paths denied; network starts with an empty allowlist (`AROVA_SANDBOX_ALLOWED_DOMAINS`).
- **Windows:** if not already provisioned, run `node sandbox-host/node_modules/@anthropic-ai/sandbox-runtime/dist/cli.js windows-install` from an elevated native console (UAC; creates a local `srt-sandbox` user and WFP filters). On a shared machine use `--skip-profile-grant`. For an explicit global installation use its configured JS entry instead. Provisioning is never automatic.
- **Security:** this shares the host kernel. It is not a multi-tenant boundary and the model cannot toggle it. Unset the env var to disable it. Review the separate host lock with `npm --prefix sandbox-host audit --omit=dev` before opting in (or review the actual external runtime). Its unresolved upstream dependency advisory is not fixed by separating it from the default app. Review both host npm/Bun locks together with native runtime compatibility before merging a host package update; do not auto-merge an upstream update.
- **Configuration limits:** the server-side `AROVA_SANDBOX_ALLOWED_DOMAINS` input is limited to 65,536 characters, up to 128 entries and 512 characters per entry. Existing comma/whitespace separation and entry formats are unchanged. Invalid oversized configuration leaves the local provider unconfigured and refuses commands. Keep the provider disabled unless its runtime and host isolation are appropriate for your deployment; these bounds are defense in depth, not a vendor security patch.

## Tool loop and search

Each agent has a **Tool loop** toggle in **Capabilities**. When on, the model may call its granted read-only local tools, `web_fetch`, `web_search` when a search provider is configured, and eligible per-seat MCP reads. MCP write or external operations are refused by the loop. There is no model-driven shell or graphical browser. The reply loop permits up to four model completion turns, further narrowed by the seat's Max turns (at least one model reply turn when provider and budget allow), and eight processed model-requested tool attempts total (including refused or unadvertised requests). These are distinct from underlying HTTP requests and separately budget-checked routing, consultation or optional memory-capture calls. Once eight requests are processed, any remaining model turn may synthesize without offered tools; an oversized batch stops before the next request, retains prior observed evidence and marks the answer incomplete.

The answer arrives **after the loop finishes, not token-by-token**; the composer says so. The stored reply carries `toolsUsed` and numbered `sources`, and the thread renders a Sources line with real links.

Search is configuration, not code:

```bash
# SearXNG (JSON API) or any endpoint returning {results:[{title,url,snippet|content}]}
SEARCH_PROVIDER=searxng
SEARCH_BASE_URL=http://localhost:8888
# Brave
SEARCH_PROVIDER=brave
SEARCH_API_KEY=...
# Local endpoints need this; they are refused otherwise.
SEARCH_ALLOW_LOCAL=1
```

`web_search` is offered only when the provider is configured and the seat also holds `web_fetch`. No provider means no search tool, not a fabricated answer.

## Evals

**Automations → Evals** scores prompts by case-insensitive expected-fragment checks (not an LLM judge). Tasks can be grouped into suites, including scheduled suites with call ceilings. `npm run evals` runs the regression gate against stored suites. Skipped attempts (for example, a missing provider or insufficient budget) are not passes; a gate that skipped all suites did not verify model quality. Use it as a reproducible smoke/regression harness, not a general capability benchmark. New suite runs record `STOPPED_AT_CEILING` only when the configured call ceiling prevents the next task, and `STOPPED_EARLY` when an attempt explicitly halts further work (for example, cancellation, budget or uncertain response/usage). Older stored ceiling statuses could include other halts; they are not rewritten. Both are incomplete evidence, not a full gate pass.

For an actual CI regression requirement, run `npm run evals -- --require-complete` (optionally add `--suite "Suite name"`). The default pass rate is still scored passes divided by scored attempts, and default mode permits explicit skips; partial or unscored evidence is reported as such, not a full pass. Strict mode exits 1 when no suites exist, any selected task is missing, skipped, errored or unstarted, or a suite is below `EVAL_GATE_MIN_PASS` (a fraction from 0 to 1, default 0.9). Invalid arguments/settings or an unmatched named suite exit 2. These commands use the configured database and model, record eval history, and can consume model calls; run them only against the intended test installation.

For CI that needs a structured evidence artifact, use `npm run --silent evals -- --require-complete --json` (redirect stdout to a file if desired). It emits one versioned JSON report: policy, selected/acknowledged suite counts, scored and coverage counts, verdicts, and persisted suite-history IDs. JSON excludes prompts, answers, provider details and credentials, but includes suite names and internal suite/history IDs, so handle it as workspace data. `allSuitesPassed` is true only for a fully scored, fully passing selected run; permissive skip/partial exit 0 is not a full pass. If execution is interrupted, the report marks a runtime error and lists only acknowledged history rows; other writes may have occurred. Errors use fixed stderr diagnostics and the documented nonzero exit codes; `--help` prints help text. See [the report fields and exit behavior](docs/EVAL-GATE-REPORT.md).

## Agent registry

**Settings → Agent registry** lists every seat with team and manager, provider, static built-in grant count, normalized permission mode, last run and status, exact run and routine counts, and pending approvals. Run, routine and pending counts are SQL aggregates, not the board's 60-row window. Built-in grants follow the actual normalization and deny rules: unavailable, unknown, denied and duplicate grants do not inflate them, and legacy missing capabilities use the same defaults as execution. This count is not live tool access: team eligibility, permission mode, Tool loop, configured search and discovered MCP tools apply separately. The view is read-only, does not invent a health score and adds no data beyond what the workspace already exposes to its members.

**Export audit JSON** downloads runs, steps, events, approvals, delegations, memory, channel status and sandbox status for this workspace. It deliberately excludes message bodies, channel target URLs/tokens, model keys, session tokens and agent instructions; the file is capped at 5,000 rows per table. Exported approval `status` stays as stored history; `effectiveStatus` and `actionableAtSnapshot` describe only that row at the database-clock timestamp `approvalEvidence.checkedAt` (null when no rows), never permission to approve/execute or a total pending count.

**Full JSON export/import** carries supported workspace records and message text, not uploaded file bytes. New full exports omit usable attachment references and retain bounded descriptive omission metadata; importing old v1 JSON does the same. A restored message shows that its files were not included. Re-upload files if needed; the source workspace and its stored bytes are untouched. JSON is not a complete installation backup. Preserve the database and the [attachment storage directory](docs/ATTACHMENT-STORAGE.md) together. Neither audit nor full JSON includes structured eval tasks, suites, results or recorded suite-run coverage/CI gate history; restored generic run/step text is not restored eval evidence.

## Infrastructure boundaries

- Anonymous workspace cookies are only demo identities; account sign-in does not grant external account access. Native Gmail, GitHub, Calendar and general Slack-account OAuth tools are still unavailable.
- The shell sandbox is person-operated and shares a host kernel. Arova does not provide graphical desktop control, browser streams, snapshots or takeover. MCP trust and authorization depend on the configured server and policy gate.
- A real run and its channel delivery have separate outcomes. Clock/worker heartbeats indicate recent activity, not completed work. Approval proposals expire after ten minutes; resolving a general chat approval records a single decision, not an automatically executed external write.
- Sample rows are labelled. Skipped evals and unconfigured capabilities must never be mistaken for success.

## Operational checklist before production

Use the [release candidate checklist](docs/RELEASE-CHECKLIST.md) to record exact-main CI, dependency review/audit, recovery and live staging evidence before deciding what is ready for rollout.

The implemented pieces above are not proof of production readiness. Before public rollout, verify authenticated membership and route protections; isolate workspaces and secrets; audit the trust of every connector and inbound endpoint; test queue recovery, quotas and cancellations; verify the backup/restore of the database and attachment storage; and run the test suite, typecheck, production build and relevant live integration checks. Keep real credentials in protected configuration or the vault, with a separate protected encryption key. Explicitly migrate legacy plaintext webhook destinations and address existing inbound bearer-token storage before public rollout; new outbound encryption does not migrate old rows or historical backups. Record any unverified integration instead of showing it as live. Do not expose an unreviewed installation as a multi-tenant SaaS.
