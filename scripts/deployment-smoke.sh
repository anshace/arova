#!/usr/bin/env bash
# Hosted CI only: exercise production Compose files with a new disposable test database,
# test files, dummy configuration, and no model/provider credentials. Never run on a deployment host.
set -Eeuo pipefail
umask 077

fail() { echo "deployment smoke: $*" >&2; exit 1; }

[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == Linux && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] || fail "only run on a disposable GitHub-hosted Linux runner"
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]] || fail "missing CI run identity"
[[ -n "${GITHUB_WORKSPACE:-}" && "$(pwd -P)" == "$(realpath "$GITHUB_WORKSPACE")" ]] || fail "not in the disposable checkout"
[[ -n "${RUNNER_TEMP:-}" && -d "$RUNNER_TEMP" ]] || fail "missing CI temporary directory"
[[ -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" && "$(docker context show)" == default ]] || fail "refusing a non-default Docker context"
[[ ! -e .env && ! -L .env && ! -e .env.local && ! -L .env.local ]] || fail "refusing existing application environment files"

project="arova-smoke-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
restore_project="$project-restore"
# Refuse even an accidental collision; cleanup must only touch resources from this run.
assert_project_empty() {
  local name=$1 containers volumes networks
  containers="$(docker ps -aq --filter "label=com.docker.compose.project=$name")" || fail "could not check existing containers"
  volumes="$(docker volume ls -q --filter "label=com.docker.compose.project=$name")" || fail "could not check existing volumes"
  networks="$(docker network ls -q --filter "label=com.docker.compose.project=$name")" || fail "could not check existing networks"
  [[ -z "$containers" && -z "$volumes" && -z "$networks" ]] || fail "project already has resources"
}
assert_project_empty "$project"
assert_project_empty "$restore_project"
docker compose version

fixture="$(mktemp -d "$RUNNER_TEMP/arova-smoke.XXXXXXXX")"
export AROVA_ATTACHMENTS_DIR="$fixture/attachments"
restore_dir="$fixture/restored-attachments"
backup_dir="$fixture/backup"
mkdir -m 700 "$AROVA_ATTACHMENTS_DIR" "$restore_dir" "$backup_dir"
mkdir -m 700 "$backup_dir/attachments"
# Explicit synthetic value overrides any runner-level interpolation; no real credentials passed.
export POSTGRES_PASSWORD=arova_smoke_fixture
unset COMPOSE_PROFILES COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE
export COMPOSE_PARALLEL_LIMIT=1
base=(docker compose -p "$project" --env-file .env -f deploy/docker-compose.yml)
stack=("${base[@]}" -f deploy/docker-compose.attachments.yml --profile worker)
# The recovery rehearsal has an independent DB volume/network and attachment directory.
restore=(env "AROVA_ATTACHMENTS_DIR=$restore_dir" docker compose -p "$restore_project" --env-file .env
  -f deploy/docker-compose.yml -f deploy/docker-compose.attachments.yml)
env_created=0
restore_created=0
restore_image_tag="$restore_project-app"
restore_image_id=""
fixture_worker=""

# Stop only the run-specific detached synthetic fixture worker, if it is still running.
stop_fixture_worker() {
  if [[ -z "$fixture_worker" ]]; then return 0; fi
  local container
  container="$(docker ps -q --filter "name=^/$fixture_worker$" --filter "label=com.docker.compose.project=$restore_project")" || return 1
  if [[ -z "$container" ]]; then return 0; fi
  [[ "$container" =~ ^[0-9a-f]+$ ]] || return 1
  docker stop --time 10 "$container" >/dev/null
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  local down_rc=0 restore_down_rc=0 alias_rc=0 fixture_rc=0 current_alias_id
  if [[ -n "$fixture_worker" ]]; then
    if (( rc != 0 )); then docker logs --tail=80 "$fixture_worker"; fi
    stop_fixture_worker || fixture_rc=$?
  fi
  if (( restore_created )); then
    if (( rc != 0 )); then
      "${restore[@]}" ps -a
      "${restore[@]}" logs --no-color --tail=80 db
    fi
    "${restore[@]}" down --volumes --remove-orphans --timeout 10
    restore_down_rc=$?
  fi
  if (( restore_down_rc == 0 && fixture_rc != 0 )); then restore_down_rc=$fixture_rc; fi
  # Untag only the unique alias created from the verified source image by this run. Never
  # delete by image ID or remove a tag that now points to a different artifact.
  if (( restore_down_rc == 0 )) && [[ -n "$restore_image_id" ]]; then
    current_alias_id="$(docker image inspect --format '{{.Id}}' "$restore_image_tag" 2>/dev/null)"
    if [[ "$current_alias_id" == "$restore_image_id" ]]; then
      docker image rm "$restore_image_tag"
      alias_rc=$?
    else
      echo "deployment smoke: recovery image alias changed; refusing to remove it" >&2
      alias_rc=1
    fi
    if (( restore_down_rc == 0 && alias_rc != 0 )); then restore_down_rc=$alias_rc; fi
  fi
  if (( env_created )); then
    if (( rc != 0 )); then
      "${stack[@]}" ps -a
      "${stack[@]}" logs --no-color --tail=80 db app worker
    fi
    # Only the collision-checked, run-specific Compose project's ephemeral volumes/resources.
    "${stack[@]}" down --volumes --remove-orphans --timeout 10
    down_rc=$?
    if (( down_rc == 0 && restore_down_rc == 0 )); then rm -f -- .env; fi
  fi
  if (( down_rc == 0 && restore_down_rc == 0 )) && [[ "$fixture" == "$RUNNER_TEMP"/arova-smoke.* && -d "$fixture" && ! -L "$fixture" ]]; then
    rm -rf -- "$fixture"
  fi
  if (( rc == 0 && restore_down_rc != 0 )); then rc=$restore_down_rc; fi
  if (( rc == 0 && down_rc != 0 )); then rc=$down_rc; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Noclobber adds a second check against replacing a real environment file.
(
  set -o noclobber
  cat > .env <<'ENV'
POSTGRES_PASSWORD=arova_smoke_fixture
PROVIDERS=
OPENAI_API_KEY=
XAI_API_KEY=
CRON_SECRET=
ENV
)
env_created=1

[[ "$("${base[@]}" config --services | sort)" == $'app\ndb' ]] || fail "worker was active without its profile"
[[ "$("${stack[@]}" config --services | sort)" == $'app\ndb\nworker' ]] || fail "worker profile not resolved"
"${stack[@]}" build app worker
start_stack() {
  # The queue worker intentionally has no HTTP healthcheck. Some Compose versions reject an
  # unhealthchecked service under --wait, so wait for db/app and verify worker by DB heartbeat.
  "${stack[@]}" up -d --no-build --wait --wait-timeout 180 "$@" db app
  "${stack[@]}" up -d --no-build --no-deps "$@" worker
}
start_stack

dbsql() { "${stack[@]}" exec -T -e PGCONNECT_TIMEOUT=5 -e "PGOPTIONS=-c statement_timeout=10000" db psql -X -v ON_ERROR_STOP=1 -U arova -d arova "$@"; }
assert_http() {
  local endpoint=$1
  timeout 15s "${stack[@]}" exec -T app wget -qO- "http://127.0.0.1:3000/api/$endpoint" |
    python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin) == {"ok": True} else 1)'
}
assert_worker() {
  local seen container started
  for _ in {1..30}; do
    container="$("${stack[@]}" ps -q worker)"
    if [[ "$container" =~ ^[0-9a-f]+$ ]]; then
      started="$(docker inspect --format '{{.State.StartedAt}}' "$container")"
      # Require a row created after this specific container start; an older fresh beat is not enough.
      seen="$(dbsql -At -v started="$started" <<'SQL'
SELECT count(*) FROM public.worker_heartbeats
WHERE started_at >= :'started'::timestamptz AND last_seen_at > now() - interval '90 seconds';
SQL
)"
      if [[ "$seen" =~ ^[1-9][0-9]*$ ]]; then return; fi
    fi
    sleep 2
  done
  fail "no fresh durable worker heartbeat from the current container"
}
assert_no_jobs() { [[ "$(dbsql -Atqc 'SELECT count(*) FROM public.jobs')" == 0 ]] || fail "unexpected test jobs"; }
assert_worker_retired() { [[ "$(dbsql -Atqc 'SELECT count(*) FROM public.worker_heartbeats')" == 0 ]] || fail "gracefully stopped worker retained presence"; }
assert_http health
assert_http ready
assert_worker
assert_no_jobs
echo "PASS fresh Compose bootstrap, readiness and worker heartbeat"

# Run the application entry points against a second empty database in this disposable server.
# The fixture launches the same built Next artifact and its model/MCP gateway on loopback only.
dbsql -qc 'CREATE DATABASE arova_agent_acceptance'
"${stack[@]}" run --rm --no-deps -T \
  -e AROVA_ACCEPTANCE_DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_agent_acceptance \
  app node --test scripts/fixtures/agent-acceptance.mjs
echo "PASS synthetic agent HTTP acceptance, model/MCP refusals, partials and durable evidence"

# Membership, session and restore cases have a separate empty schema. No actual OIDC
# issuer is contacted; only synthetic pre-verified identities can enter these tests.
dbsql -qc 'CREATE DATABASE arova_auth_acceptance'
"${stack[@]}" run --rm --no-deps -T \
  -e AROVA_AUTH_ACCEPTANCE_DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_auth_acceptance \
  app node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test scripts/fixtures/auth-postgres-smoke.mjs
echo "PASS concurrent synthetic admission and membership, dormant restore and workspace isolation"

# Separately exercise the configured real OIDC routes against a strict loopback HTTPS issuer.
# A fresh ephemeral certificate is trusted only by the synthetic Next child, never globally.
mkdir -m 700 "$fixture/oidc"
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 \
  -subj '/CN=arova-synthetic-oidc' -addext 'subjectAltName=IP:127.0.0.1' \
  -keyout "$fixture/oidc/key.pem" -out "$fixture/oidc/cert.pem" >/dev/null 2>&1
dbsql -qc 'CREATE DATABASE arova_oidc_acceptance'
"${stack[@]}" run --rm --no-deps -T \
  -v "$fixture/oidc:/run/arova-oidc-fixture:ro" \
  -e AROVA_OIDC_ACCEPTANCE_DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_oidc_acceptance \
  app node --test scripts/fixtures/oidc-loopback-smoke.mjs
echo "PASS configured synthetic HTTPS OIDC callback, key rotation, sign-out and revocation"

# The host-only CLI and its independent package must not be present in either default image.
for service in app worker; do
  "${stack[@]}" exec -T "$service" sh -ec '
    for path in /app/node_modules/@anthropic-ai/sandbox-runtime /app/node_modules/.bin/srt /app/sandbox-host; do
      if [ -e "$path" ] || [ -L "$path" ]; then exit 1; fi
    done
  ' || fail "default $service image contains opt-in host sandbox files"
  "${stack[@]}" exec -T "$service" node --input-type=module -e '
    import { sandboxProvider } from "./src/lib/sandbox.ts";
    if (sandboxProvider.name !== "unconfigured") process.exit(1);
  ' || fail "default $service sandbox provider was not disabled"
done
echo "PASS default app and worker omit opt-in host sandbox runtime and provider stays disabled"

# Synthetic fixtures only. The workspace is paused and has no routines, jobs or model configuration.
workspace=ca000000-0000-4000-8000-000000000001
agent=ca000000-0000-4000-8000-000000000002
message=ca000000-0000-4000-8000-000000000003
file_id=ca000000-0000-4000-8000-000000000004
mkdir -m 700 "$AROVA_ATTACHMENTS_DIR/$workspace"
file="$AROVA_ATTACHMENTS_DIR/$workspace/$file_id"
printf 'arova synthetic deployment fixture\n' > "$file"
size="$(stat -c %s "$file")"

dbsql -v workspace="$workspace" -v agent="$agent" -v message="$message" -v file_id="$file_id" -v size="$size" <<'SQL'
BEGIN;
INSERT INTO public.workspaces(id,name,paused_at) VALUES (:'workspace'::uuid,'Deployment smoke fixture',now());
INSERT INTO public.agents(id,workspace_id,name,role) VALUES (:'agent'::uuid,:'workspace'::uuid,'Fixture agent','fixture');
INSERT INTO public.messages(id,workspace_id,agent_id,role,content,attachments)
VALUES (:'message'::uuid,:'workspace'::uuid,:'agent'::uuid,'user','Synthetic fixture',
  jsonb_build_array(jsonb_build_object('id',:'file_id','name','fixture.txt','mime','text/plain','size',:'size'::int)));
COMMIT;
SQL

assert_fixture() {
  local count
  count="$(dbsql -Atqc "SELECT count(*) FROM public.messages WHERE id = '$message' AND workspace_id = '$workspace'")"
  [[ "$count" == 1 ]] || fail "synthetic attachment reference missing"
  printf 'arova synthetic deployment fixture\n' | cmp -s - "$file" || fail "host attachment bytes changed"
  "${stack[@]}" exec -T app cat "/app/.data/attachments/$workspace/$file_id" | cmp -s - "$file" ||
    fail "attachment bind did not preserve the bytes inside the app"
}
# Recreate even the DB container while retaining its project volume; the schema must not be reset.
"${stack[@]}" stop app worker
assert_worker_retired
start_stack --force-recreate
assert_http ready
assert_worker
assert_fixture
assert_no_jobs
echo "PASS database row and mounted attachment survive container recreation"

# Prove the actual default startup command fails closed, not just the helper in isolation.
"${stack[@]}" stop app worker
assert_worker_retired
mv -- "$file" "$fixture/held-smoke-file"
set +e
guard_output="$(timeout --kill-after=5s 45s "${stack[@]}" run --rm --no-deps -T app 2>&1)"
guard_rc=$?
set -e
mv -- "$fixture/held-smoke-file" "$file"
if [[ "$guard_rc" != 1 || "$guard_output" != *"missing=1"* || "$guard_output" != *"refusing startup"* ]]; then
  printf '%s\n' "$guard_output" | tail -n 30 >&2
  fail "missing-reference startup guard did not refuse the synthetic fixture"
fi
start_stack
assert_http ready
assert_worker
assert_fixture
assert_no_jobs
echo "PASS missing attachment prevented startup, restoring verified bytes permits recovery"

# A preserved container volume is not a backup. Quiesce every synthetic application writer,
# capture the DB archive plus the mounted bytes, and validate in separate recovery storage.
"${stack[@]}" stop app worker
assert_worker_retired
assert_no_jobs
# A separately backed-up fixture key is necessary to read an encrypted credential after restore.
# Generate only a new synthetic key and never include it in the database/attachment archive.
openssl rand -hex 32 > "$fixture/vault-key"
[[ "$(stat -c %a "$fixture/vault-key")" == 600 ]] || fail "synthetic vault key permissions are not private"
vault_key="$(cat "$fixture/vault-key")"
vault_digest="$("${stack[@]}" run --rm --no-deps -T \
  -e AROVA_VAULT_RECOVERY_DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova \
  -e "AROVA_QA_VAULT_KEY=$vault_key" --entrypoint node app scripts/fixtures/vault-recovery-smoke.mjs seed)"
unset vault_key
[[ "$vault_digest" =~ ^[0-9a-f]{64}$ ]] || fail "synthetic credential envelope not verified before backup"
"${stack[@]}" exec -T db pg_dump -U arova -d arova --format=custom > "$backup_dir/database.dump"
[[ -s "$backup_dir/database.dump" ]] || fail "database backup is empty"
cp -a "$AROVA_ATTACHMENTS_DIR/." "$backup_dir/attachments/"
(
  cd "$backup_dir"
  sha256sum database.dump "attachments/$workspace/$file_id" > SHA256SUMS
  sha256sum -c SHA256SUMS
)
cp -a "$backup_dir/attachments/." "$restore_dir/"
restored_file="$restore_dir/$workspace/$file_id"
cmp -s "$file" "$restored_file" || fail "restored attachment differs from source"
cmp -s "$backup_dir/attachments/$workspace/$file_id" "$restored_file" || fail "restored attachment differs from backup"

# Run only a second DB and one-off read-only checks, never a restored scheduler/queue worker.
# Recheck the target before creating anything, then use its own Compose project/volume.
assert_project_empty "$restore_project"
restore_created=1
[[ "$("${restore[@]}" config --services | sort)" == $'app\ndb' ]] || fail "restore worker must remain inactive"
"${restore[@]}" up -d --no-build --wait --wait-timeout 180 db
# The target project bootstraps its default database; create a separate, truly empty database
# for the archive. No --clean, DROP, or overwrite of either initialized database is needed.
"${restore[@]}" exec -T db createdb -U arova --template=template0 arova_restore_fixture
restoresql() { "${restore[@]}" exec -T -e PGCONNECT_TIMEOUT=5 -e "PGOPTIONS=-c statement_timeout=10000" db psql -X -v ON_ERROR_STOP=1 -U arova -d arova_restore_fixture "$@"; }
[[ "$(restoresql -Atqc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")" == 0 ]] ||
  fail "restore database was not empty"
"${restore[@]}" exec -T db pg_restore -U arova -d arova_restore_fixture --exit-on-error --single-transaction --no-owner --no-privileges < "$backup_dir/database.dump"
restored="$(restoresql -At -v workspace="$workspace" -v agent="$agent" -v message="$message" -v file_id="$file_id" -v size="$size" <<'SQL'
SELECT current_database() = 'arova_restore_fixture'
  AND (SELECT count(*) FROM public.workspaces) = 1
  AND (SELECT count(*) FROM public.agents) = 1
  AND (SELECT count(*) FROM public.messages) = 1
  AND EXISTS (
    SELECT 1 FROM public.messages m
    JOIN public.workspaces w ON w.id = m.workspace_id
    JOIN public.agents a ON a.id = m.agent_id AND a.workspace_id = w.id
    WHERE w.id = :'workspace'::uuid AND w.name = 'Deployment smoke fixture'
      AND w.paused_at IS NOT NULL AND a.id = :'agent'::uuid AND a.name = 'Fixture agent'
      AND m.id = :'message'::uuid AND m.role = 'user' AND m.content = 'Synthetic fixture'
      AND m.attachments = jsonb_build_array(jsonb_build_object(
        'id', :'file_id', 'name', 'fixture.txt', 'mime', 'text/plain', 'size', :'size'::int))
  )
  AND (SELECT count(*) FROM public.jobs) = 0
  AND (SELECT count(*) FROM public.worker_heartbeats) = 0;
SQL
)"
[[ "$restored" == t ]] || fail "restored DB records, attachment metadata or inactive queue differ"

# Reuse the exact app artifact that passed the source deployment smoke. Building a second
# project could fetch dependencies again and would test a different image rather than recovery
# with the known image. Derive and verify the unique project tags before creating an alias.
source_image_tag="$project-app"
source_images="$("${stack[@]}" config --images app)"
target_images="$("${restore[@]}" config --images app)"
grep -Fxq "$source_image_tag" <<< "$source_images" || fail "source image name was not project-scoped"
grep -Fxq "$restore_image_tag" <<< "$target_images" || fail "recovery image name was not project-scoped"
source_app_id="$("${stack[@]}" ps -a -q app)"
[[ "$source_app_id" =~ ^[0-9a-f]+$ ]] || fail "source app container identity missing"
source_image_id="$(docker inspect --format '{{.Image}}' "$source_app_id")"
[[ "$source_image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "source app image identity missing"
[[ "$(docker image inspect --format '{{.Id}}' "$source_image_tag")" == "$source_image_id" ]] ||
  fail "source app image tag differs from its running artifact"
existing_alias="$(docker image ls -q --filter "reference=$restore_image_tag")" || fail "could not check recovery image alias"
[[ -z "$existing_alias" ]] || fail "recovery image alias already exists"
docker image tag "$source_image_id" "$restore_image_tag"
restore_image_id="$source_image_id"
[[ "$(docker image inspect --format '{{.Id}}' "$restore_image_tag")" == "$restore_image_id" ]] ||
  fail "recovery image alias differs from verified source artifact"
echo "PASS recovery uses the exact verified source application image"
# Fixed synthetic target DSN, explicit one-off commands, and --pull never below.
restore_run=("${restore[@]}" run --rm --no-deps --pull never -T
  -e 'DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_restore_fixture'
  -e SCHEDULER_WORKER=off --entrypoint node app)
restore_check="$("${restore_run[@]}" scripts/attachments-check.ts 2>&1)" ||
  { printf '%s\n' "$restore_check" >&2; fail "restored attachment verification failed"; }
[[ "$restore_check" == *"rows=1, refs=1, valid=1"* ]] || fail "restore check did not inspect the expected attachment"
# A read-only restore check uses the separately retained key, never a model/connector runtime.
vault_key="$(cat "$fixture/vault-key")"
restored_vault_digest="$("${restore[@]}" run --rm --no-deps --pull never -T \
  -e AROVA_VAULT_RECOVERY_DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_restore_fixture \
  -e "AROVA_QA_VAULT_KEY=$vault_key" --entrypoint node app scripts/fixtures/vault-recovery-smoke.mjs verify)"
unset vault_key
[[ "$restored_vault_digest" == "$vault_digest" ]] || fail "restored synthetic credential envelope differs"
echo "PASS synthetic credential archive recovery requires the separately retained key"
# Later fixture clones deliberately require an empty credential table. Preserve the original
# archive/source, and retire only the proved fictional envelope from this restored test DB.
retired_vault="$(restoresql -At -v workspace="$workspace" <<'SQL'
WITH retired AS (
  DELETE FROM public.credentials
  WHERE current_database() = 'arova_restore_fixture'
    AND id = 'ca000000-0000-4000-8000-000000000006'::uuid
    AND workspace_id = :'workspace'::uuid
    AND kind = 'api' AND label = 'synthetic recovery fixture'
  RETURNING 1
)
SELECT count(*) FROM retired;
SQL
)"
[[ "$retired_vault" == 1 && "$(restoresql -Atqc 'SELECT count(*) FROM public.credentials')" == 0 ]] ||
  fail "could not isolate downstream recovery clones from the synthetic vault fixture"
"${restore_run[@]}" --input-type=module -e '
  import { checkDatabaseSchema } from "./src/lib/schema-readiness.ts";
  if (!await checkDatabaseSchema(AbortSignal.timeout(2500))) process.exitCode = 1;
' || fail "restored schema readiness failed"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "restore started an application writer"
assert_no_jobs
[[ "$(dbsql -Atqc "SELECT count(*) FROM public.messages WHERE id = '$message' AND workspace_id = '$workspace'")" == 1 ]] ||
  fail "source database was changed during restore"
cmp -s "$backup_dir/attachments/$workspace/$file_id" "$file" || fail "source attachment was changed during restore"
(
  cd "$backup_dir"
  sha256sum -c SHA256SUMS
)
echo "PASS database archive and attachment checksum verified after restore to separate storage"

# Worker startup must check the whole application schema, not only the Compose DB health tables.
# These checks execute the real worker entry in a one-off container against *only* the disposable
# recovery project. There is no provider configuration or supported runnable job kind.
assert_worker_schema_refused() {
  local target=$1 output rc
  set +e
  output="$(timeout --kill-after=5s 30s "${restore[@]}" run --rm --no-deps --pull never -T \
    -e "DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/$target" \
    -e SCHEDULER_WORKER=off --entrypoint node app \
    --import ./scripts/worker-hooks.mjs src/worker/index.ts 2>&1)"
  rc=$?
  set -e
  if [[ "$rc" != 1 || "$output" != *"Queue worker startup refused: database schema is not ready."* ||
        "$output" == *"polling every"* || "$output" == *"claimed "* ||
        "$output" == *"postgresql://"* || "$output" == *"arova_smoke_fixture"* ]]; then
    printf '%s\n' "$output" | tail -n 30 >&2
    fail "queue worker did not refuse incomplete schema without leaking connection details"
  fi
}
"${restore[@]}" exec -T db createdb -U arova --template=template0 arova_worker_empty_fixture
assert_worker_schema_refused arova_worker_empty_fixture

# Simulate an old schema (a required non-DB-health column absent). A synthetic unrecognized kind
# would be claimable if intake started; it cannot call a provider. No original source rows change.
job=ca000000-0000-4000-8000-000000000005
restoresql -v workspace="$workspace" -v job="$job" <<'SQL'
BEGIN;
ALTER TABLE public.eval_suites RENAME COLUMN name TO smoke_held_name;
UPDATE public.workspaces SET paused_at = NULL WHERE id = :'workspace'::uuid;
INSERT INTO public.jobs (id, workspace_id, kind, status)
VALUES (:'job'::uuid, :'workspace'::uuid, 'schema_smoke_no_action', 'QUEUED');
COMMIT;
SQL
assert_worker_schema_refused arova_restore_fixture
[[ "$(restoresql -Atqc 'SELECT count(*) FROM public.worker_heartbeats')" == 0 ]] ||
  fail "worker advertised presence on incomplete schema"
[[ "$(restoresql -Atqc "SELECT count(*) FROM public.jobs WHERE id = '$job' AND status = 'QUEUED' AND attempts = 0 AND worker_id IS NULL AND lease_until IS NULL")" == 1 ]] ||
  fail "worker claimed work on incomplete schema"
# Revert only our synthetic missing-column fixture. Validate schema readiness again without
# consuming the test job or starting the restored scheduler or queue worker service.
restoresql -v workspace="$workspace" -v job="$job" <<'SQL'
BEGIN;
ALTER TABLE public.eval_suites RENAME COLUMN smoke_held_name TO name;
UPDATE public.workspaces SET paused_at = now() WHERE id = :'workspace'::uuid;
DELETE FROM public.jobs WHERE id = :'job'::uuid AND kind = 'schema_smoke_no_action';
COMMIT;
SQL
"${restore_run[@]}" --input-type=module -e '
  import { checkDatabaseSchema } from "./src/lib/schema-readiness.ts";
  if (!await checkDatabaseSchema(AbortSignal.timeout(2500))) process.exitCode = 1;
' || fail "readiness did not recover after restoring required schema column"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "schema guard started a long-running writer"
echo "PASS worker refused empty and incomplete schemas before heartbeat or job claim; restored schema is ready"

# Suite-history migration: the already collision-checked recovery project is entirely disposable.
# Build a true 0009 database, archive it, restore into a NEW empty named database, and migrate only
# that clone. No application writer or model runs on either migration fixture.
legacy_eval_db=arova_eval_legacy_fixture
upgrade_eval_db=arova_eval_upgrade_fixture
evalsql() {
  local target=$1; shift
  [[ "$target" == "$legacy_eval_db" || "$target" == "$upgrade_eval_db" ]] || fail "unexpected eval fixture database"
  "${restore[@]}" exec -T -e PGCONNECT_TIMEOUT=5 -e "PGOPTIONS=-c statement_timeout=10000" db \
    psql -X -v ON_ERROR_STOP=1 -U arova -d "$target" "$@"
}
evalschema() {
  local target=$1 expected=$2
  [[ "$target" == "$legacy_eval_db" || "$target" == "$upgrade_eval_db" ]] || fail "unexpected eval readiness target"
  "${restore[@]}" run --rm --no-deps --pull never -T \
    -e "DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/$target" \
    -e SCHEDULER_WORKER=off --entrypoint node app --input-type=module -e '
      import { checkDatabaseSchema } from "./src/lib/schema-readiness.ts";
      const expected = process.argv[1] === "true";
      if ((await checkDatabaseSchema(AbortSignal.timeout(2500))) !== expected) process.exitCode = 1;
    ' "$expected"
}
fresh_evidence="$(dbsql -Atqc "SELECT
  (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='suite_runs' AND is_nullable='YES'
   AND column_name IN ('expected_task_count','available_task_count','gate_threshold','gate_require_complete','gate_verdict')) = 5
  AND (SELECT count(*) FROM pg_constraint WHERE conrelid='public.suite_runs'::regclass AND convalidated
   AND conname IN ('suite_runs_coverage_counts_check','suite_runs_gate_evidence_check')) = 2")"
[[ "$fresh_evidence" == t ]] || fail "fresh suite history evidence schema or constraints missing"
"${restore[@]}" exec -T db createdb -U arova --template=template0 "$legacy_eval_db"
legacy_eval_files=(drizzle/000[0-9]_*.sql)
[[ "${#legacy_eval_files[@]}" == 10 ]] || fail "unexpected legacy eval baseline files"
{
  for sql_file in "${legacy_eval_files[@]}"; do
    [[ -f "$sql_file" ]] || fail "legacy baseline file missing"
    cat "$sql_file"
    printf '\n'
  done
} | evalsql "$legacy_eval_db" --single-transaction -f -
evalsql "$legacy_eval_db" --single-transaction -f - < scripts/fixtures/eval-history-legacy.sql
evalschema "$legacy_eval_db" false || fail "new schema readiness incorrectly accepted legacy eval database"
assert_worker_schema_refused "$legacy_eval_db"
"${restore[@]}" exec -T db pg_dump -U arova -d "$legacy_eval_db" --format=custom > "$backup_dir/eval-legacy.dump"
[[ -s "$backup_dir/eval-legacy.dump" ]] || fail "legacy eval archive empty"
(
  cd "$backup_dir"
  sha256sum eval-legacy.dump > EVAL-SHA256SUMS
  sha256sum -c EVAL-SHA256SUMS
)
"${restore[@]}" exec -T db createdb -U arova --template=template0 "$upgrade_eval_db"
[[ "$(evalsql "$upgrade_eval_db" -Atqc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")" == 0 ]] || fail "eval upgrade clone not empty"
"${restore[@]}" exec -T db pg_restore -U arova -d "$upgrade_eval_db" --exit-on-error --single-transaction --no-owner --no-privileges < "$backup_dir/eval-legacy.dump"
evalschema "$upgrade_eval_db" false || fail "restored legacy eval clone unexpectedly ready"
evalsql "$upgrade_eval_db" --single-transaction -f - < drizzle/0010_eval_run_evidence.sql
evalschema "$upgrade_eval_db" false || fail "current readiness accepted 0010 without benchmark fields"
evalsql "$upgrade_eval_db" --single-transaction -f - < drizzle/0011_eval_benchmark_identity.sql
evalschema "$upgrade_eval_db" false || fail "pre-ownership schema unexpectedly ready"
evalsql "$upgrade_eval_db" --single-transaction -f - < drizzle/0012_run_queue_attempts.sql
evalschema "$upgrade_eval_db" false || fail "pre-routine-ownership schema unexpectedly ready"
evalsql "$upgrade_eval_db" --single-transaction -f - < drizzle/0013_routine_run_claims.sql
evalschema "$upgrade_eval_db" true || fail "migrated schema not ready"
evalsql "$upgrade_eval_db" --single-transaction -f - < scripts/fixtures/eval-history-upgraded.sql
evalsql "$upgrade_eval_db" --single-transaction -f - < scripts/fixtures/eval-benchmark-upgraded.sql
legacy_unchanged="$(evalsql "$legacy_eval_db" -Atqc "SELECT
  (SELECT count(*) FROM public.suite_runs)=1
  AND EXISTS (SELECT 1 FROM public.suite_runs WHERE passed=1 AND failed=1 AND skipped=1 AND errored=0 AND model_calls=2)
  AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='suite_runs'
    AND column_name IN ('expected_task_count','available_task_count','gate_threshold','gate_require_complete','gate_verdict'))
  AND (SELECT count(*) FROM public.jobs)=0 AND (SELECT count(*) FROM public.worker_heartbeats)=0")"
[[ "$legacy_unchanged" == t ]] || fail "legacy eval source database changed"
[[ "$(evalsql "$upgrade_eval_db" -Atqc "SELECT (SELECT count(*) FROM public.jobs)=0 AND (SELECT count(*) FROM public.worker_heartbeats)=0")" == t ]] || fail "eval migration fixture unexpectedly ran work"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "eval migration fixture started an application writer"
(
  cd "$backup_dir"
  sha256sum -c EVAL-SHA256SUMS
)
echo "PASS fresh eval evidence, archive-restored legacy upgrade, readiness, history and rollback writer compatibility"

# Exercise scheduler admission on a separate clone of the verified synthetic recovery database.
# Its due watch and stale run are inert fixture data; no queue consumer/provider is started.
# The actual scheduler/cron entry points must refuse all writes while a required column is missing,
# then resume in the same process when only the fixture's schema is repaired.
"${restore[@]}" exec -T db createdb -U arova --template=arova_restore_fixture arova_scheduler_fixture
timeout --kill-after=5s 60s "${restore[@]}" run --rm --no-deps --pull never -T \
  -e 'DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_scheduler_fixture' \
  -e SCHEDULER_WORKER=off -e CRON_SECRET=arova_scheduler_smoke_fixture \
  -e "AROVA_SMOKE_PROJECT=$restore_project" -e "GITHUB_ACTIONS=$GITHUB_ACTIONS" \
  -e "RUNNER_ENVIRONMENT=$RUNNER_ENVIRONMENT" -e "RUNNER_OS=$RUNNER_OS" \
  -e "GITHUB_RUN_ID=$GITHUB_RUN_ID" -e "GITHUB_RUN_ATTEMPT=$GITHUB_RUN_ATTEMPT" \
  --entrypoint node app --import ./scripts/worker-hooks.mjs scripts/scheduler-schema-smoke.ts
[[ "$(restoresql -Atqc "SELECT
  (SELECT count(*) FROM public.runs)=0
  AND (SELECT count(*) FROM public.watches)=0
  AND (SELECT count(*) FROM public.jobs)=0
  AND EXISTS (SELECT 1 FROM public.workspaces WHERE id='$workspace' AND paused_at IS NOT NULL)")" == t ]] ||
  fail "scheduler smoke modified the original recovery database"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "scheduler guard started a long-running writer"

# Verify automatic work pause, resume and the concurrent claim boundary with a separate
# synthetic recovery clone. Inline fixture agents are paused; no provider/delivery/consumer.
"${restore[@]}" exec -T db createdb -U arova --template=arova_restore_fixture arova_scheduler_pause_fixture
timeout --kill-after=5s 75s "${restore[@]}" run --rm --no-deps --pull never -T \
  -e 'DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_scheduler_pause_fixture' \
  -e SCHEDULER_WORKER=off -e "AROVA_SMOKE_PROJECT=$restore_project" \
  -e "GITHUB_ACTIONS=$GITHUB_ACTIONS" -e "RUNNER_ENVIRONMENT=$RUNNER_ENVIRONMENT" -e "RUNNER_OS=$RUNNER_OS" \
  -e "GITHUB_RUN_ID=$GITHUB_RUN_ID" -e "GITHUB_RUN_ATTEMPT=$GITHUB_RUN_ATTEMPT" \
  --entrypoint node app --import ./scripts/worker-hooks.mjs scripts/scheduler-pause-smoke.ts
[[ "$(restoresql -Atqc "SELECT
  (SELECT count(*) FROM public.runs)=0
  AND (SELECT count(*) FROM public.routines)=0
  AND (SELECT count(*) FROM public.watches)=0
  AND (SELECT count(*) FROM public.jobs)=0
  AND EXISTS (SELECT 1 FROM public.workspaces WHERE id='$workspace' AND paused_at IS NOT NULL)")" == t ]] ||
  fail "pause smoke modified the original recovery database"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "pause guard started a long-running writer"

# Explicitly invalid numeric configuration must stop the actual worker before a heartbeat,
# job claim or opt-in retention cleanup. Use only another disposable synthetic recovery clone.
config_db=arova_worker_config_fixture
"${restore[@]}" exec -T db createdb -U arova --template=arova_restore_fixture "$config_db"
configsql() { "${restore[@]}" exec -T -e PGCONNECT_TIMEOUT=5 -e "PGOPTIONS=-c statement_timeout=10000" db psql -X -v ON_ERROR_STOP=1 -U arova -d "$config_db" "$@"; }
config_job=ca000000-0000-4000-8000-000000000008
config_event=ca000000-0000-4000-8000-000000000009
configsql -v workspace="$workspace" -v job="$config_job" -v event="$config_event" <<'SQL'
BEGIN;
UPDATE public.workspaces SET paused_at = NULL WHERE id = :'workspace'::uuid;
INSERT INTO public.jobs (id,workspace_id,kind,status) VALUES (:'job'::uuid,:'workspace'::uuid,'config_smoke_no_action','QUEUED');
INSERT INTO public.events (id,workspace_id,type,detail,created_at)
VALUES (:'event'::uuid,:'workspace'::uuid,'config.smoke','Synthetic retention fixture',now()-interval '7 days');
COMMIT;
SQL
assert_worker_config_refused() {
  local name=$1 value=$2 output rc
  set +e
  output="$(timeout --kill-after=5s 30s "${restore[@]}" run --rm --no-deps --pull never -T \
    -e "DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/$config_db" \
    -e SCHEDULER_WORKER=off -e RETENTION_EVENTS_DAYS=1 -e "$name=$value" \
    --entrypoint node app --import ./scripts/worker-hooks.mjs src/worker/index.ts 2>&1)"
  rc=$?
  set -e
  if [[ "$rc" != 1 || "$output" != *"Queue worker startup refused: $name must be a whole number from"* ||
        "$output" == *"polling every"* || "$output" == *"claimed "* || "$output" == *"retention: swept"* ||
        "$output" == *"postgresql://"* || "$output" == *"arova_smoke_fixture"* || "$output" == *"config_smoke_invalid_value"* ]]; then
    printf '%s\n' "$output" | tail -n 30 >&2
    fail "worker numeric configuration was not refused before intake"
  fi
  [[ "$(configsql -Atqc "SELECT
    (SELECT count(*) FROM public.worker_heartbeats)=0
    AND (SELECT count(*) FROM public.jobs WHERE id='$config_job' AND status='QUEUED' AND attempts=0 AND worker_id IS NULL AND lease_until IS NULL)=1
    AND (SELECT count(*) FROM public.events WHERE id='$config_event')=1")" == t ]] ||
    fail "invalid worker configuration changed heartbeat, queued job or retention fixture"
}
assert_worker_config_refused WORKER_CONCURRENCY 1.5
assert_worker_config_refused RETENTION_USAGE_DAYS config_smoke_invalid_value
[[ "$(restoresql -Atqc "SELECT (SELECT count(*) FROM public.jobs)=0 AND EXISTS(SELECT 1 FROM public.workspaces WHERE id='$workspace' AND paused_at IS NOT NULL)")" == t ]] ||
  fail "worker configuration smoke modified the original recovery database"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "worker configuration guard started a long-running writer"
echo "PASS invalid worker concurrency and retention configuration refused before heartbeat, claim or deletion without echoing values"

# The retention policy is destructive by design. Exercise it only on another explicit disposable
# clone, with synthetic old/fresh event and usage rows and no actual queue work or provider.
retention_db=arova_retention_fixture
retention_source_snapshot() {
  restoresql -Atqc "SELECT jsonb_build_object(
    'events',(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.events e),
    'usage',(SELECT jsonb_agg(to_jsonb(u) ORDER BY u.id) FROM public.model_usage u),
    'policies',(SELECT jsonb_agg(jsonb_build_array(id,retention_events_days,retention_usage_days) ORDER BY id) FROM public.workspaces))"
}
retention_original="$(retention_source_snapshot)"
"${restore[@]}" exec -T db createdb -U arova --template=arova_restore_fixture "$retention_db"
retentionsql() { "${restore[@]}" exec -T -e PGCONNECT_TIMEOUT=5 -e "PGOPTIONS=-c statement_timeout=10000" db psql -X -v ON_ERROR_STOP=1 -U arova -d "$retention_db" "$@"; }
retention_inherit=cc000000-0000-4000-8000-000000000001
retention_positive=cc000000-0000-4000-8000-000000000002
# Retain the exact synthetic UTC days so crossing midnight during CI cannot change the assertion.
retention_fresh_day="$(retentionsql -Atqc "SELECT to_char((now() AT TIME ZONE 'UTC')::date,'YYYY-MM-DD')")"
retention_old_day="$(retentionsql -Atqc "SELECT to_char((now() AT TIME ZONE 'UTC')::date-7,'YYYY-MM-DD')")"
[[ "$retention_fresh_day" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ && "$retention_old_day" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] ||
  fail "invalid synthetic retention dates"
retentionsql -v keep="$workspace" -v inherit="$retention_inherit" -v positive="$retention_positive" \
  -v fresh_day="$retention_fresh_day" -v old_day="$retention_old_day" <<'SQL'
BEGIN;
UPDATE public.workspaces SET retention_events_days=0,retention_usage_days=0 WHERE id=:'keep'::uuid;
INSERT INTO public.workspaces(id,name,paused_at,retention_events_days,retention_usage_days)
VALUES (:'inherit'::uuid,'Synthetic inherit retention',now(),NULL,NULL),
       (:'positive'::uuid,'Synthetic positive retention',now(),30,30);
INSERT INTO public.events(workspace_id,type,detail,created_at)
SELECT w.id,'retention.smoke',f.detail,f.created_at
FROM public.workspaces w CROSS JOIN (VALUES ('old',now()-interval '7 days'),('fresh',now())) f(detail,created_at)
WHERE w.id IN (:'keep'::uuid,:'inherit'::uuid,:'positive'::uuid);
INSERT INTO public.model_usage(workspace_id,provider,day,calls)
SELECT w.id,'retention_smoke_fixture',f.day,0
FROM public.workspaces w CROSS JOIN (VALUES (:'old_day'),(:'fresh_day')) f(day)
WHERE w.id IN (:'keep'::uuid,:'inherit'::uuid,:'positive'::uuid);
COMMIT;
SQL
[[ "$(retentionsql -Atqc "SELECT current_database()='arova_retention_fixture'
  AND (SELECT count(*) FROM public.events WHERE type='retention.smoke')=6
  AND (SELECT count(*) FROM public.model_usage WHERE provider='retention_smoke_fixture')=6
  AND (SELECT count(*) FROM public.workspaces WHERE paused_at IS NULL)=0
  AND (SELECT count(*) FROM public.jobs)=0 AND (SELECT count(*) FROM public.worker_heartbeats)=0")" == t ]] ||
  fail "expected only the disposable synthetic retention fixture"

retention_expected() {
  retentionsql -Atqc "SELECT
    (SELECT count(*) FROM public.events WHERE type='retention.smoke')=5
    AND (SELECT count(*) FROM public.model_usage WHERE provider='retention_smoke_fixture')=5
    AND (SELECT count(*) FROM public.events WHERE type='retention.smoke' AND workspace_id='$workspace')=2
    AND (SELECT count(*) FROM public.model_usage WHERE provider='retention_smoke_fixture' AND workspace_id='$workspace')=2
    AND (SELECT count(*) FROM public.events WHERE type='retention.smoke' AND workspace_id='$retention_positive')=2
    AND (SELECT count(*) FROM public.model_usage WHERE provider='retention_smoke_fixture' AND workspace_id='$retention_positive')=2
    AND (SELECT count(*) FROM public.events WHERE type='retention.smoke' AND workspace_id='$retention_inherit' AND detail='fresh')=1
    AND (SELECT count(*) FROM public.model_usage WHERE provider='retention_smoke_fixture' AND workspace_id='$retention_inherit'
      AND day='$retention_fresh_day')=1
    AND (SELECT count(*) FROM public.jobs)=0"
}
retention_name="$restore_project-retention-check"
existing_retention="$(docker ps -aq --filter "name=^/$retention_name$")" || fail "could not check retention fixture worker identity"
[[ -z "$existing_retention" ]] || fail "retention fixture worker name collision"
fixture_worker="$retention_name"
"${restore[@]}" run --rm --no-deps --pull never -d --name "$fixture_worker" \
  -e "DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/$retention_db" \
  -e SCHEDULER_WORKER=off -e WORKER_CONCURRENCY=1 -e WORKER_POLL_MS=500 \
  -e RETENTION_EVENTS_DAYS=1 -e RETENTION_USAGE_DAYS=1 -e RETENTION_SWEEP_MS=60000 \
  --entrypoint node app --import ./scripts/worker-hooks.mjs src/worker/index.ts
[[ "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}} {{.Image}}' "$fixture_worker")" == "$restore_project $restore_image_id" ]] ||
  fail "retention fixture worker is not the verified recovery artifact"
swept=0
for _ in {1..30}; do
  if [[ "$(retention_expected)" == t ]]; then swept=1; break; fi
  [[ "$(docker inspect --format '{{.State.Running}}' "$fixture_worker")" == true ]] ||
    fail "retention fixture worker stopped before expected filtering"
  sleep 1
done
[[ "$swept" == 1 ]] || fail "retention worker did not preserve zero/positive overrides and delete only inherited old rows"
stop_fixture_worker || fail "could not gracefully stop retention fixture worker"
[[ -z "$(docker ps -q --filter "name=^/$fixture_worker$")" ]] || fail "retention fixture worker remained running"
fixture_worker=""
[[ "$(retention_expected)" == t && "$(retentionsql -Atqc 'SELECT count(*) FROM public.worker_heartbeats')" == 0 ]] ||
  fail "retention fixture changed after graceful worker stop"
[[ "$(retention_source_snapshot)" == "$retention_original" ]] ||
  fail "retention fixture modified the original recovery database"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "retention fixture left a long-running writer"
echo "PASS explicit zero and positive retention overrides preserved old rows; only inherited old fixture rows deleted"

# Exercise the exact worker with synthetic local-only seats in a separate recovery clone. The
# fixture deliberately rejects an audit insert and a final SUCCEEDED update after aggregate writes.
# An expired ambiguous RUNNING job must not be replayed; a missing/foreign/conflicting suite fails.
suite_db=arova_eval_terminal_fixture
suite_source_snapshot() {
  restoresql -Atqc "SELECT jsonb_build_object(
    'jobs',(SELECT jsonb_agg(to_jsonb(j) ORDER BY j.id) FROM public.jobs j),
    'suites',(SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM public.eval_suites s),
    'history',(SELECT jsonb_agg(to_jsonb(h) ORDER BY h.id) FROM public.suite_runs h),
    'events',(SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM public.events e),
    'usage',(SELECT jsonb_agg(to_jsonb(u) ORDER BY u.id) FROM public.model_usage u))"
}
suite_original="$(suite_source_snapshot)"
"${restore[@]}" exec -T db createdb -U arova --template=arova_restore_fixture "$suite_db"
suitesql() { "${restore[@]}" exec -T -e PGCONNECT_TIMEOUT=5 -e "PGOPTIONS=-c statement_timeout=10000" db psql -X -v ON_ERROR_STOP=1 -U arova -d "$suite_db" "$@"; }
suitesql < scripts/fixtures/queued-suite-terminal.sql
[[ "$(suitesql -Atqc "SELECT count(*) FROM public.jobs WHERE status='QUEUED' AND kind='eval_suite' AND attempts=0")" == 6 ]] ||
  fail "expected only six queued synthetic suite jobs"
suite_expected() { suitesql -Atq < scripts/fixtures/queued-suite-terminal-check.sql; }
suite_name="$restore_project-suite-check"
existing_suite="$(docker ps -aq --filter "name=^/$suite_name$")" || fail "could not check suite fixture worker identity"
[[ -z "$existing_suite" ]] || fail "suite fixture worker name collision"
fixture_worker="$suite_name"
"${restore[@]}" run --rm --no-deps --pull never -d --name "$fixture_worker" \
  -e "DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/$suite_db" \
  -e SCHEDULER_WORKER=off -e WORKER_CONCURRENCY=1 -e WORKER_POLL_MS=500 -e WORKER_LEASE_MS=10000 \
  -e RETENTION_EVENTS_DAYS=0 -e RETENTION_USAGE_DAYS=0 \
  --entrypoint node app --import ./scripts/worker-hooks.mjs src/worker/index.ts
[[ "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}} {{.Image}}' "$fixture_worker")" == "$restore_project $restore_image_id" ]] ||
  fail "queued suite fixture worker is not the verified recovery artifact"
suite_done=0
for _ in {1..45}; do
  if [[ "$(suite_expected)" == t ]]; then suite_done=1; break; fi
  [[ "$(docker inspect --format '{{.State.Running}}' "$fixture_worker")" == true ]] ||
    fail "queued suite worker stopped before expected evidence"
  sleep 1
done
[[ "$suite_done" == 1 ]] || fail "queued suite evidence or ambiguous lease invariant failed"
suite_logs="$(docker logs "$fixture_worker" 2>&1)"
[[ "$(grep -Fc 'Scheduled suite evidence could not be confirmed; inspect the uncertain queue job.' <<< "$suite_logs")" == 2 ]] ||
  fail "expected two sanitized terminal persistence refusals"
if grep -Fq 'queued_suite_smoke_' <<< "$suite_logs"; then fail "worker exposed raw synthetic constraint diagnostics"; fi
# There must be no renewed or retried attempt after the expired lease while this worker still polls.
sleep 2
[[ "$(suite_expected)" == t ]] || fail "expired ambiguous suite attempt was changed or replayed"
stop_fixture_worker || fail "could not gracefully stop suite fixture worker"
[[ -z "$(docker ps -q --filter "name=^/$fixture_worker$")" ]] || fail "suite fixture worker remained running"
fixture_worker=""
[[ "$(suite_expected)" == t && "$(suitesql -Atqc 'SELECT count(*) FROM public.worker_heartbeats')" == 0 ]] ||
  fail "queued suite fixture changed after graceful stop"
[[ "$(suite_source_snapshot)" == "$suite_original" ]] || fail "suite fixture modified the original recovery database"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "suite fixture left a long-running writer"
echo "PASS queued suite completion is atomic; late audit and job update refusals roll back aggregate, expired attempts not replayed, unavailable suites fail; no provider usage"

# Verify admitted queue subjects in a separate, synthetic recovery clone.
"${restore[@]}" exec -T db createdb -U arova --template=arova_restore_fixture arova_queue_subject_fixture
"${restore[@]}" run --rm --no-deps --pull never -T \
  -e "DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_queue_subject_fixture" \
  -e "GITHUB_ACTIONS=$GITHUB_ACTIONS" -e "RUNNER_ENVIRONMENT=$RUNNER_ENVIRONMENT" -e "RUNNER_OS=$RUNNER_OS" \
  -e "GITHUB_RUN_ID=$GITHUB_RUN_ID" -e "GITHUB_RUN_ATTEMPT=$GITHUB_RUN_ATTEMPT" \
  -e "AROVA_SMOKE_PROJECT=$restore_project" -e SCHEDULER_WORKER=off \
  --entrypoint node app --import ./scripts/worker-hooks.mjs scripts/fixtures/queue-subject-smoke.ts
[[ "$(restoresql -Atqc 'SELECT count(*) FROM public.jobs')" == 0 ]] ||
  fail "queue subject fixture modified the original recovery queue"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "queue subject fixture left a long-running writer"

# Exercise real schedule claims with the transaction-bound enqueue API. Synthetic heartbeat
# selects the durable-queue routine branch; no actual consumer, provider, or delivery is running.
"${restore[@]}" exec -T db createdb -U arova --template=arova_restore_fixture arova_scheduler_queue_fixture
"${restore[@]}" run --rm --no-deps --pull never -T \
  -e "DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_scheduler_queue_fixture" \
  -e "GITHUB_ACTIONS=$GITHUB_ACTIONS" -e "RUNNER_ENVIRONMENT=$RUNNER_ENVIRONMENT" -e "RUNNER_OS=$RUNNER_OS" \
  -e "GITHUB_RUN_ID=$GITHUB_RUN_ID" -e "GITHUB_RUN_ATTEMPT=$GITHUB_RUN_ATTEMPT" \
  -e "AROVA_SMOKE_PROJECT=$restore_project" -e SCHEDULER_WORKER=off \
  --entrypoint node app --import ./scripts/worker-hooks.mjs scripts/scheduler-queue-smoke.ts
[[ "$(restoresql -Atqc 'SELECT count(*) FROM public.jobs')" == 0 ]] ||
  fail "scheduler queue fixture modified the original recovery queue"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "scheduler queue fixture left a long-running writer"

# Exercise the real inbox completion transaction using synthetic replies only.
"${restore[@]}" exec -T db createdb -U arova --template=arova_restore_fixture arova_inbox_completion_fixture
"${restore[@]}" run --rm --no-deps --pull never -T \
  -e "DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_inbox_completion_fixture" \
  -e "GITHUB_ACTIONS=$GITHUB_ACTIONS" -e "RUNNER_ENVIRONMENT=$RUNNER_ENVIRONMENT" -e "RUNNER_OS=$RUNNER_OS" \
  -e "GITHUB_RUN_ID=$GITHUB_RUN_ID" -e "GITHUB_RUN_ATTEMPT=$GITHUB_RUN_ATTEMPT" \
  -e "AROVA_SMOKE_PROJECT=$restore_project" -e SCHEDULER_WORKER=off \
  --entrypoint node app --import ./scripts/worker-hooks.mjs scripts/fixtures/inbox-completion-smoke.ts
[[ "$(restoresql -Atqc 'SELECT count(*) FROM public.jobs')" == 0 ]] ||
  fail "inbox completion fixture modified the original recovery queue"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "inbox completion fixture left a long-running writer"

# Exercise manual suite finalization through the board action and actual PostgreSQL writes.
"${restore[@]}" exec -T db createdb -U arova --template=arova_restore_fixture arova_manual_suite_fixture
"${restore[@]}" run --rm --no-deps --pull never -T \
  -e "DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_manual_suite_fixture" \
  -e "GITHUB_ACTIONS=$GITHUB_ACTIONS" -e "RUNNER_ENVIRONMENT=$RUNNER_ENVIRONMENT" -e "RUNNER_OS=$RUNNER_OS" \
  -e "GITHUB_RUN_ID=$GITHUB_RUN_ID" -e "GITHUB_RUN_ATTEMPT=$GITHUB_RUN_ATTEMPT" \
  -e "AROVA_SMOKE_PROJECT=$restore_project" -e SCHEDULER_WORKER=off \
  --entrypoint node app --import ./scripts/worker-hooks.mjs scripts/fixtures/manual-suite-smoke.ts
[[ "$(suite_source_snapshot)" == "$suite_original" ]] || fail "manual suite fixture modified the original recovery database"
# Immutable operational ownership is checked in its own disposable clone.
"${restore[@]}" exec -T db createdb -U arova --template=arova_restore_fixture arova_queue_attempt_fixture
"${restore[@]}" run --rm --no-deps --pull never -T \
  -e "DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_queue_attempt_fixture" \
  -e "GITHUB_ACTIONS=$GITHUB_ACTIONS" -e "RUNNER_ENVIRONMENT=$RUNNER_ENVIRONMENT" -e "RUNNER_OS=$RUNNER_OS" \
  -e "GITHUB_RUN_ID=$GITHUB_RUN_ID" -e "GITHUB_RUN_ATTEMPT=$GITHUB_RUN_ATTEMPT" \
  -e "AROVA_SMOKE_PROJECT=$restore_project" -e SCHEDULER_WORKER=off \
  --entrypoint node app --import ./scripts/worker-hooks.mjs scripts/fixtures/queue-run-ownership-smoke.ts
[[ "$(restoresql -Atqc 'SELECT count(*) FROM public.jobs')" == 0 ]] ||
  fail "queue attempt fixture modified the original recovery queue"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "queue attempt fixture left a long-running writer"

# Exercise only the real consumer claim SQL on a separate disposable clone, not job execution.
"${restore[@]}" exec -T db createdb -U arova --template=arova_restore_fixture arova_queue_pause_fixture
"${restore[@]}" run --rm --no-deps --pull never -T \
  -e "DATABASE_URL=postgresql://arova:arova_smoke_fixture@db:5432/arova_queue_pause_fixture" \
  -e "GITHUB_ACTIONS=$GITHUB_ACTIONS" -e "RUNNER_ENVIRONMENT=$RUNNER_ENVIRONMENT" -e "RUNNER_OS=$RUNNER_OS" \
  -e "GITHUB_RUN_ID=$GITHUB_RUN_ID" -e "GITHUB_RUN_ATTEMPT=$GITHUB_RUN_ATTEMPT" \
  -e "AROVA_SMOKE_PROJECT=$restore_project" -e SCHEDULER_WORKER=off \
  --entrypoint node app --import ./scripts/worker-hooks.mjs scripts/fixtures/queue-consumer-pause-smoke.ts
[[ "$(restoresql -Atqc 'SELECT count(*) FROM public.jobs')" == 0 ]] ||
  fail "queue pause fixture modified the original recovery queue"
[[ "$("${restore[@]}" ps --services --status running)" == db ]] || fail "queue pause fixture left a long-running writer"
