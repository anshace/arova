# Running Arova 24/7

A routine can only fire while **something is awake and watching the clock**. Arova gives you two ways to be
awake, and you can use both together. The **Automations → 24/7 control room** in the app shows, live, which
one is actually ticking.

| | Built-in worker | Outside clock (`/api/cron`) |
|---|---|---|
| What it is | A loop inside the server process, started by `src/instrumentation.ts` | Any scheduler that makes an HTTP call |
| Needs | A host that keeps the process running | A public URL and `CRON_SECRET` |
| Granularity | Every 30 s (`SCHEDULER_INTERVAL_SECONDS`) | Whatever the caller does (1–5 min typical) |
| Fails when | The process sleeps, restarts or is stopped | The caller stops calling |

## Why it was not running 24/7 before

Previously a due routine was only claimed when someone **loaded the workspace**. Close the tab and the clock
stopped. Now `src/instrumentation.ts` starts a worker on server boot that claims due routines on its own, and
`/api/cron` lets an outside clock do it. Both use the same atomic claim, so running them together never
double-fires a routine. If the server was off when a routine fell due, it fires once on the next tick.

The two clocks schedule work; a separate **durable queue worker** (`npm run worker`) executes queued
jobs. Routines have an inline fallback when the queue worker is not live, but watches, digests,
and scheduled evaluation suites rely on the queue worker. A running web server alone is not proof
that these jobs are being processed.

## Option A — host the server somewhere that stays up (recommended)

Any always-on machine works: a VPS, Railway, Fly.io, a home server. No cron needed.

**Docker Compose** (web app, opt-in durable queue worker and Postgres, restart after crashes and reboots)

**Attachment safety:** the default web container's uploaded files are not persistent across container
recreation. Use the explicit [attachment-storage overlay](ATTACHMENT-STORAGE.md) for new deployments;
for an existing installation with uploads, follow the backup and verification steps **before**
rebuilding or recreating the old container. Keep both Compose files in future commands after migration.

```bash
# From the root of your Arova checkout, on a NEW installation:
cp .env.example .env        # set a unique URI-safe POSTGRES_PASSWORD and your application configuration
export AROVA_ATTACHMENTS_DIR="$HOME/arova-attachments"
install -d -m 700 "$AROVA_ATTACHMENTS_DIR"
docker compose --env-file .env -f deploy/docker-compose.yml \
  -f deploy/docker-compose.attachments.yml --profile worker up -d --build
```

**Fresh database vs. upgrade.** On an empty Compose database volume, Postgres applies the numbered
`drizzle/*.sql` files in order and in one transaction. The web process never pushes schema changes,
even if an older environment still sets `DRIZZLE_PUSH`. An existing volume is left untouched.
The database startup check verifies that an early and a late baseline table are accessible; it
is not a full schema-drift detector. A standalone app container needs a separately provisioned database.
Compose fixes the app's internal port at 3000; a standalone container can set `PORT` and publish the matching port.
The web process retains the scheduled clock; the `worker` service runs the queue consumer and publishes
no ports. It is gated behind the `worker` profile: with no profile enabled, `docker compose up` starts
only `db` and `app`, so older deployments do not activate a queue consumer unexpectedly. Both wait
for the database's startup healthcheck, including the queue and heartbeat tables.
The web image's healthcheck calls `/api/ready`: this returns 200 only when the current application's
declared public tables and columns are visible in PostgreSQL. It returns 503 for an incomplete,
unreachable or slow database, with a short probe deadline and generic boolean response. The older
`/api/health` connectivity check remains available. Readiness is not a migration tool, full constraint
or type audit, attachment integrity check, or proof that a model provider or worker is functioning.

The queue worker also runs the same bounded schema readiness probe **before** advertising a
heartbeat, claiming jobs or applying retention policies. It exits with a generic diagnostic if the
database is unreachable or the current application's required columns are missing; it does not apply
migrations or attempt pending work. Finish and verify the applicable migration before restarting the
worker. This startup check is not a continuous schema audit; quiesce all writers during upgrades.

The in-process clock, authenticated external cron and board-load scheduling fallback also check the required
schema before each scheduling pass. While readiness is unavailable they do not write a fresh scheduler
heartbeat, reconcile runs or claim occurrences; authenticated `/api/cron` returns 503 with a generic
error. The in-process clock keeps checking on its configured interval and resumes admission when the
schema is ready again. This is an intake check, not a migration or a substitute for stopping all writers
before changing schema.

**Workspace pause.** Pausing automatic work stops new scheduled intake (including board-load fallback)
and new queue-worker claims. A paused workspace keeps its existing due times and queued records;
resuming lets the next clock and worker poll admit them under the normal single catch-up and
occurrence-deduplication rules. For queued routines, watches, digests and evaluation suites, the
schedule advance and durable occurrence commit together. A failed enqueue leaves that occurrence
due rather than advancing without a job; the workspace pause lock covers both writes. Queue
consumers also lock the active workspace during their atomic job claim: if pause wins the lock,
the consumer skips without spending an attempt; if claim wins first, a concurrent pause waits until admission commits.
Inline routine execution remains outside a transaction. Already-claimed or executing work may finish: pause is not cancellation,
does not permanently disable routines, and does not prohibit explicit manual actions. Historical
run reconciliation remains independent of the automatic intake boundary.

The worker has no HTTP server; check its container status and logs and the queue-worker heartbeat
in **Automations → 24/7**. Processes stopped during a job have up to two minutes to finish after
SIGTERM. The consumer refreshes its heartbeat independently of job duration; during graceful
shutdown it stops accepting new jobs, wakes idle consumers, retires its own presence row and drains
already claimed work. An unexpected stop can leave a heartbeat until it becomes stale. The queue
panel counts all waiting jobs and `RUNNING` jobs with missing or expired leases for the current
workspace. Treat such jobs as needing inspection: they are not automatically replayed, because an
external action may already have happened. A fresh heartbeat does not prove that every job succeeded.

A run recorded as `RUNNING` for at least 15 minutes appears as **long-running** in the workspace's
run list and control room. It is an observation, not a failure, a restart diagnosis or proof
that an executor is still active. Queue lease status is a separate signal: a current lease does
not prove an external effect completed, and an expired lease does not prove it did not. Review the
recorded steps, queue state and delivery/effect history before any explicit operator decision.
The scheduler does not automatically close, clear or replay these records based on age. An
uncertain old routine may need inspection before another manual run; do not clear its status
or repeat a possible side effect simply to unblock it.

Scheduled evaluation jobs become `SUCCEEDED` only in the transaction that records their suite run,
latest applicable summary and audit event. A missing or unavailable suite or seat fails before
evaluation; a cancelled or no-longer-owned job cannot add a successful aggregate. If prompt/task
evidence or terminal persistence cannot be confirmed, inspect the recorded task history and queue
job rather than replaying it: individual task evidence may already exist, and an unacknowledged
transaction may have committed. A `SKIPPED` suite is honest recorded coverage, not a passed eval.

Before upgrading an existing installation:

1. Record the current commit or image tag. Pause scheduled work and writes, take a database backup,
   and save the app's `/app/.data/attachments` outside the container before recreating it. For Compose,
   keep the existing project name and database password; changing the password variable alone does
   not rotate the password in an initialized Postgres volume. Keep the
   credential-encryption key securely alongside your recovery materials, separate from the database dump.
2. Restore the backup into an isolated database and verify representative records and attachments.
   Compare its actual schema with the target release. Apply only the reviewed, **unapplied** SQL on
   that clone first; the baseline files are not idempotent. `npm run db:check` checks table ownership,
   not migration version or column compatibility. If the starting version is unknown, stop and reconcile it.
   The additive 0010 suite history migration has its own [upgrade and rollback runbook](EVAL-HISTORY-MIGRATION.md). Follow it with [0011 benchmark identity](EVAL-BENCHMARK.md).
3. Apply the verified migration plan during the maintenance window. Before starting a queue worker for
   the first time on an existing volume, review pending work while scheduled work and writes remain
   paused. For example, use this read-only query (no payloads or credentials are selected):

   ```sql
   SELECT workspace_id, status, count(*) FROM public.jobs
   WHERE status IN ('QUEUED', 'RETRYING', 'RUNNING')
   GROUP BY workspace_id, status ORDER BY workspace_id, status;
   ```

   Resolve or keep paused any workspaces whose old jobs should not execute. Review event/usage retention
   settings too: the worker applies configured retention policies. Do not start a worker simply to test
   it with queued real-provider work. Keep the backup and previous image
   until the new release passes checks. If rollback requires an old schema, restore to a **separate**
   volume and verify it before switching over; don't drop or overwrite the live volume.

After checking the existing queue, completing the database upgrade, and [verifying the attachment
storage migration](ATTACHMENT-STORAGE.md), resume the stack. For migrated installations, include the
attachment overlay in every Compose invocation:

```bash
# Start the full stack only when it is safe to execute any pending work.
docker compose --env-file .env -f deploy/docker-compose.yml \
  -f deploy/docker-compose.attachments.yml --profile worker up -d --build
docker compose --env-file .env -f deploy/docker-compose.yml \
  -f deploy/docker-compose.attachments.yml --profile worker ps
docker compose --env-file .env -f deploy/docker-compose.yml \
  -f deploy/docker-compose.attachments.yml --profile worker logs --tail=50 worker
```

If you need only the database and web app first, omit the `worker` profile and use `up -d --build db app`.
On a stack which already has a running worker, merely omitting the profile does not stop that container.
During maintenance, stop the web and queue processes explicitly:

```bash
docker compose --env-file .env -f deploy/docker-compose.yml \
  -f deploy/docker-compose.attachments.yml --profile worker stop app worker
```

Keep the queue worker stopped until the queue is ready, and don't start a second out-of-band worker
accidentally. Stop/restart the web app and queue worker together for upgrades rather than letting either
run against an incompatible schema. Without the worker enabled, queued watches, digests and evaluation
suites wait for a consumer.

If first-time bootstrap fails, check the database logs. Postgres doesn't rerun initialization scripts
on a nonempty data directory, even after a failure. Fix the SQL or configuration and test with a
fresh, separately named volume. Do not delete an existing volume to clear a failed startup check.

**PM2** (no Docker)

```bash
npm ci && npm run db:check && npm run build   # provision or migrate the verified database separately
npm i -g pm2 && pm2 start npm --name arova -- start
pm2 save && pm2 startup     # run the command it prints so it survives reboots
```

To run queue-dependent features outside Compose, supervise an additional `npm run worker` process
with the same environment and database (for PM2, `pm2 start npm --name arova-queue -- run worker`).

**systemd**: see `deploy/arova.service` for the web process; supervise the durable worker separately.

Check the logs for `[arova] scheduler worker started — checking for due routines every 30s`.

## Option B — hosts that sleep (Vercel, Render free, Netlify…)

Serverless processes are frozen between requests, so the built-in worker can't run. Call `/api/cron` from
outside:

1. Set `CRON_SECRET` on the server (`openssl rand -hex 32`). Until it's set, `/api/cron` returns 503.
2. Pick a caller:
   * **GitHub Actions** (free): `.github/workflows/arova-cron.yml` is already in the repo. Add the secrets
     `ARO_URL` and `CRON_SECRET`. Runs every 5 minutes.
   * **Vercel Cron**: add `{"crons":[{"path":"/api/cron","schedule":"* * * * *"}]}` to `vercel.json`.
     Vercel sends `Authorization: Bearer $CRON_SECRET` itself. Hobby plans only allow once-a-day schedules.
   * **cron-job.org / UptimeRobot / crontab**:
     `curl -X POST https://your-host/api/cron -H "Authorization: Bearer $CRON_SECRET"`

A successful call returns `{"ok":true,"workspaces":1,"claimed":1,"reaped":0,"tookMs":...}`. The legacy `reaped` field remains zero for compatibility; age alone is never a terminal run outcome.

## Putting a time trigger on an agent

1. **Automations → Routines → +** (or ask any agent: *"every weekday at 9 send me a standup summary"*).
2. Choose **Daily / Weekdays / Weekly / Hours / Minutes** and a time. The dialog previews the next three run
   times in your workspace time zone. Minute schedules start at 5 minutes.
3. **Run now** executes it immediately so you can see the result before waiting for the clock.

Each firing creates a real run with steps and posts the answer to that agent's thread. Every run is a model
call against your daily budget (`DAILY_MODEL_CALLS_LIMIT`, default 60 per provider per day). A routine that
fails ten times in a row switches itself off and tells you why.

## Webhook triggers (event-driven)

An organisation can also be briefed by an outside event: open an organisation's channel → **Trigger** → create a
token, then `POST /api/trigger` with `Authorization: Bearer <token>` and `{"text":"…"}`.

## Settings reference

| Variable | Default | Meaning |
|---|---|---|
| `SCHEDULER_WORKER` | `on` | `off` disables the in-process loop |
| `SCHEDULER_INTERVAL_SECONDS` | `30` | Loop period, clamped to 5–600 |
| `CRON_SECRET` | *(unset → endpoint closed)* | Shared secret for `/api/cron` |
| `DAILY_MODEL_CALLS_LIMIT` | `60` | Model calls per workspace/provider/day (`0` = unlimited) |
| `WORKER_CONCURRENCY` | `1` | Queue consumer loops, 1–32 |
| `WORKER_POLL_MS` | `5000` | Queue poll interval, 500–600000 ms |
| `WORKER_LEASE_MS` | `300000` | Queue lease duration, 10000–3600000 ms; renewed every 5–60 s while executing |
| `RETENTION_EVENTS_DAYS` / `RETENTION_USAGE_DAYS` | `0` | Environment retention fallback, 0–3650 whole days; 0 keeps forever |
| `RETENTION_SWEEP_MS` | `3600000` | Minimum interval between retention sweeps, 60000–604800000 ms |

Numeric durable-worker settings use these defaults only when unset or blank. Explicit
non-finite, fractional or out-of-range settings refuse startup before a heartbeat, job claim
or retention deletion, with the setting name and supported range. Valid configured whole
numbers are preserved, not silently clamped. Per-workspace retention settings still override
the environment fallback; an expired running lease remains an uncertainty signal, never automatic replay.

**Workspace retention:** blank fields (`NULL` in storage) inherit the deployment's configured
retention days; explicitly enter `0` to keep that category forever even when the deployment
has a positive retention default. Positive whole days override the deployment independently
for events and usage. Existing `NULL` settings are unchanged; review old blank settings if you
expected keep-forever on a server with positive environment defaults. No schema migration or
retention sweep is needed to save an override. A running worker applies the stored policy on its
normal sweep; deleted records cannot be recovered without a backup.

## Honest limits

* **Authentication:** OIDC accounts, revocable sessions and workspace memberships exist. Set
  `REQUIRE_SIGNIN=1` with a configured provider to require board sign-in. Verify sign-in, route protection
  and removed-member isolation before public exposure; the anonymous cookie fallback is only a demo identity.
* Routine execution runs the agent against the configured model; delivery channels can send its result.
  The chat surface also supports bounded read-only tools and configured MCP reads. There is no unrestricted
  model shell or graphical desktop. Saved configuration and accepted jobs are not evidence of completed work.
* The clock and durable queue worker have separate heartbeats. Routine work can fall back to inline
  execution; watches, digests, queued triggers/inboxes, delivery retries and scheduled suites wait for
  the worker. A recent clock beat alone does not verify completion.
* If the server is off and no outside clock can reach it, nothing new is claimed. The control room reports
  stale/missing beats instead of claiming always-on execution. Review each real run/ledger outcome.
