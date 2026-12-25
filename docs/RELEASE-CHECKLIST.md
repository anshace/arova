# Release candidate checklist

Passing repository checks is necessary, not proof that an installation is production-ready.
This is an evidence checklist, not a release approval or a deployment procedure. The disposable
CI environment uses synthetic data and no real identity or model provider credentials. Treat every
live staging check as **unverified** until it has its own recorded result.

## 1. Verify the exact candidate

- [ ] Record the full merged `main` commit SHA, lockfile revision, and application/worker image
  identity (immutable digest or verified local image ID). Recheck results after another merge;
  a green earlier PR or different image is not evidence for the integrated candidate.
- [ ] Confirm all three successful **main-push** runs for that exact commit:
  [Verify Arova](../.github/workflows/verify.yml) (locked dependencies, full tests, typecheck and
  production build), [CodeQL](../.github/workflows/codeql.yml) (analysis completed; review findings),
  and [Disposable deployment smoke](../.github/workflows/deployment-smoke.yml) (actual Docker/Compose).
  The Docker PR trigger is path-filtered, but the main-push trigger is not. Pending, skipped,
  cancelled, unsuccessful or stale runs are not passes.
- [ ] Inspect the Docker smoke evidence: fresh schema/readiness, worker startup and heartbeat,
  attachment persistence and missing-file refusal, same-image database/archive and attachment
  recovery into separate storage, old/incomplete-schema refusal, migration fixtures and
  scheduler/worker/retention boundary tests, and the [agent HTTP acceptance matrix](AGENT-ACCEPTANCE.md).
  This verifies disposable fixtures, not the intended installation. The smoke script is for hosted disposable CI only; never run it on a deployment host.
- [ ] Review dependency changes and the exact locked dependency tree. The
  [Dependency review](../.github/workflows/dependency-review.yml) workflow is PR-only. If GitHub
  returns `Forbidden` for dependency graph access, record the check as **unavailable, not passed**.
  Obtain and review current advisory evidence for the exact lockfile from a trusted registry
  (including production and build/dev dependencies, e.g. `npm audit --omit=dev` and `npm audit`).
  An incomplete/timed-out audit is not a clean report. Resolve findings, or record a narrowly scoped,
  explicitly accepted exception and mitigation; don't automatically force dependency changes.

## 2. Verify infrastructure, migration and recovery

- [ ] Run Doctor against the intended staging configuration and review every required blocker and
  incomplete feature that will be enabled. Doctor is configuration-only. Require HTTPS, protected
  server-side credentials, a dedicated Arova-owned PostgreSQL database, and a deliberate worker,
  scheduler, quota and retention configuration.
- [ ] For an existing installation, follow [the upgrade procedure](ALWAYS-ON.md) and applicable
  migration runbooks such as [eval history 0010](EVAL-HISTORY-MIGRATION.md): identify the actual
  starting schema and exact unapplied SQL, quiesce app/clock/queue writers, and inspect pending work
  and retention before starting any consumer. Never run baseline SQL twice or a destructive schema
  push against an existing database.
- [ ] Verify a database archive and [attachment backup/restore](ATTACHMENT-STORAGE.md) with the
  matching credential-encryption key retained separately and protected. Rehearse the reviewed migration and rollback on
  an isolated clone, compare schemas/constraints and representative rows and bytes, then retain
  the previous image and backup. Do not overwrite the live volume during recovery. Portable
  [workspace JSON](WORKSPACE-RESTORE.md) is not an installation backup.
- [ ] Start the matching application and worker against the verified schema only when safe.
  Observe `/api/ready` (declared table/column visibility), load a staged workspace, and confirm
  recent clock and worker presence separately. `/api/health` is only connectivity; neither a
  catalog probe nor a heartbeat proves a successful job, provider connection or full data integrity.

## 3. Verify real staging behavior within the enabled scope

Use controlled test identities, synthetic workspace data, deliberate limited model budgets and test
destinations you own. Never enable a real queue or real external delivery merely to demonstrate startup.

- [ ] **Identity and tenant boundary:** with required sign-in and the intended real HTTPS OIDC
  issuer, verify first-owner/enrollment admission and denial, existing member sign-in, sign-out and
  revocation/removed-member denial. Exercise owner/operator/viewer permissions, anonymous and
  cross-origin write refusal, and two isolated workspaces with distinct memberships. Test denied
  foreign reads/downloads/writes, owner-only restore, authorized membership switching and stale-tab context refusal
  (see [enrollment](AUTH-ENROLLMENT.md) and [restore](WORKSPACE-RESTORE.md)). Verify cookie/session
  and proxy/TLS behavior on the actual host; the anonymous cookie demo is not a public access boundary.
- [ ] **Model and evidence:** verify Auto and every enabled explicit provider with a harmless
  test prompt; observe the actual provider-backed response, persisted history and usage. Test a
  controlled failure/cancellation and verify it isn't recorded as success. For model-quality
  regression evidence, use `npm run --silent evals -- --require-complete --json` only against the
  intended test installation; verify complete scored coverage, durable suite history and recorded
  gate verdict, not merely exit 0 in permissive mode
  ([report semantics](EVAL-GATE-REPORT.md)). This calls models and can consume quota.
- [ ] **Automation and recovery:** observe an explicit harmless scheduled occurrence through a
  terminal job/run and durable evidence. Verify pause/resume, cancellation, bounded quota,
  retention policy and clock/worker health; distinguish queued, running, failed and completed
  records and separate run and delivery outcomes. Inspect an interrupted/expired-lease fixture
  without automatically replaying uncertain external work. A paused workspace blocks new automatic
  intake, not work already claimed.
- [ ] **Authorization and integration:** verify scoped, expiring, single-decision approvals and
  refusal of stale, consumed or differently bound requests
  ([binding rules](APPROVAL-BINDINGS.md)); approving a general chat request is not external execution.
  For each enabled integration verify the intended harmless read or explicitly authorized test
  delivery, durable outcome, credential redaction (including viewer access and exports), denied
  unauthorized/revoked access, and failure without a fabricated success. Verify that unauthorized
  or approval-required MCP writes do not execute, and bad/revoked cron or ingress credentials
  do not claim or enqueue work. Review legacy
  credential migration before public rollout
  ([channel credentials](CHANNEL-CREDENTIALS.md)); never expose credentials in evidence.
- [ ] **Optional shell sandbox:** keep disabled unless the actual host runtime and isolation,
  filesystem/network policy and unresolved dependency risks have been reviewed and accepted.
  Sandbox configuration and input/output bounds are defense in depth, not vendor
  patches. This is person-operated host-kernel isolation, not an independent public multi-tenant
  execution boundary. The default app and Docker image omit the native local-os runtime; the opt-in
  `sandbox-host` install has its own pinned npm/Bun locks. If enabling local-os, review a separate
  `npm --prefix sandbox-host audit --omit=dev` (or the actual external runtime's dependency audit),
  and document accepted unresolved host risk. A clean root audit does not remediate host advisories.
  Disabling an already-installed host feature does not remove its dependency risk. A missing
  provider, disabled feature or synthetic test is not runtime proof.

## 4. Record the release decision

For each gate, store the candidate SHA/image identity, staging environment alias, date, check/run
link or protected evidence reference, outcome (`PASS`, `FAILED`, `UNVERIFIED`, or `N/A` with an
explicit disabled/not-in-scope rationale), and any accepted exception, owner and review date.
Do not include keys, bearer URLs, real addresses, prompts, raw exception dumps or private exports.

Do not expose an installation publicly while required identity, tenant, recovery, migration,
dependency/security or safety gates remain failed or unverified. Disable and explicitly exclude
unverified optional integrations from the release scope. CodeQL success alone is not a security
certification; a configured capability is not a verified live service.
