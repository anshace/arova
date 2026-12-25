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
# Refuse even an accidental collision; cleanup must only touch resources from this run.
containers="$(docker ps -aq --filter "label=com.docker.compose.project=$project")" || fail "could not check existing containers"
volumes="$(docker volume ls -q --filter "label=com.docker.compose.project=$project")" || fail "could not check existing volumes"
networks="$(docker network ls -q --filter "label=com.docker.compose.project=$project")" || fail "could not check existing networks"
[[ -z "$containers" && -z "$volumes" && -z "$networks" ]] || fail "project already has resources"
docker compose version

fixture="$(mktemp -d "$RUNNER_TEMP/arova-smoke.XXXXXXXX")"
export AROVA_ATTACHMENTS_DIR="$fixture/attachments"
mkdir -m 700 "$AROVA_ATTACHMENTS_DIR"
# Explicit synthetic value overrides any runner-level interpolation; no real credentials passed.
export POSTGRES_PASSWORD=arova_smoke_fixture
unset COMPOSE_PROFILES COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE
export COMPOSE_PARALLEL_LIMIT=1
base=(docker compose -p "$project" --env-file .env -f deploy/docker-compose.yml)
stack=("${base[@]}" -f deploy/docker-compose.attachments.yml --profile worker)
env_created=0

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  local down_rc=0
  if (( env_created )); then
    if (( rc != 0 )); then
      "${stack[@]}" ps -a
      "${stack[@]}" logs --no-color --tail=80 db app worker
    fi
    # Only the collision-checked, run-specific Compose project's ephemeral volumes/resources.
    "${stack[@]}" down --volumes --remove-orphans --timeout 10
    down_rc=$?
    if (( down_rc == 0 )); then rm -f -- .env; fi
  fi
  if (( down_rc == 0 )) && [[ "$fixture" == "$RUNNER_TEMP"/arova-smoke.* && -d "$fixture" && ! -L "$fixture" ]]; then
    rm -rf -- "$fixture"
  fi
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
