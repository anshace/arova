#!/usr/bin/env bash
# Hosted CI only. Reuse this run's built app image, but boot a fresh local-demo stack.
set -Eeuo pipefail
umask 077

fail() { echo "local quickstart smoke: $*" >&2; exit 1; }

[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == Linux && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] || fail "only run on a disposable GitHub-hosted Linux runner"
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]] || fail "missing CI run identity"
[[ -n "${GITHUB_WORKSPACE:-}" && "$(pwd -P)" == "$(realpath "$GITHUB_WORKSPACE")" ]] || fail "not in disposable checkout"
[[ -n "${RUNNER_TEMP:-}" && -d "$RUNNER_TEMP" ]] || fail "missing CI temporary directory"
[[ -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" && "$(docker context show)" == default ]] || fail "refusing a non-default Docker context"
[[ ! -e .env && ! -L .env && ! -e .env.local && ! -L .env.local ]] || fail "refusing existing application environment files"

# This is the exact image built by the preceding deployment smoke, not a registry image.
source="arova-smoke-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}-app"
source_id="$(docker image inspect --format '{{.Id}}' "$source")"
[[ "$source_id" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "missing run-specific app image"

project="arova-quickstart-$(openssl rand -hex 8)"
[[ "$project" =~ ^arova-quickstart-[0-9a-f]{16}$ ]] || fail "invalid project name"
image="$project-app"
for kind in containers volumes networks; do
  case "$kind" in
    containers) existing="$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ;;
    volumes) existing="$(docker volume ls -q --filter "label=com.docker.compose.project=$project")" ;;
    networks) existing="$(docker network ls -q --filter "label=com.docker.compose.project=$project")" ;;
  esac
  [[ -z "$existing" ]] || fail "project already has $kind"
done
if docker image inspect "$image" >/dev/null 2>&1; then fail "project image already exists"; fi
# The documented loopback port must be free after the preceding stack's cleanup.
python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",3000)); s.close()' || fail "local demo port already in use"

fixture="$(mktemp -d "$RUNNER_TEMP/arova-local-quickstart.XXXXXXXX")"
attachments="$fixture/attachments"
mkdir -m 700 "$attachments"
unset COMPOSE_PROFILES COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE POSTGRES_PASSWORD AROVA_ATTACHMENTS_DIR
stack=(docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.attachments.yml -f deploy/docker-compose.local.yml)
env_created=0
alias_created=0

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  local down_rc=0 alias_rc=0 current_id
  if (( env_created )); then
    if (( rc != 0 )); then
      "${stack[@]}" ps -a
      "${stack[@]}" logs --no-color --tail=40 db app
    fi
    # Deliberate fixture-only deletion after checking the documented non-deleting down.
    "${stack[@]}" down --volumes --remove-orphans --timeout 10
    down_rc=$?
    if (( down_rc == 0 )); then rm -f -- .env; fi
  fi
  if (( alias_created && down_rc == 0 )); then
    current_id="$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null)"
    if [[ "$current_id" == "$source_id" ]]; then
      docker image rm "$image" >/dev/null
      alias_rc=$?
    else
      echo "local quickstart smoke: image alias changed; refusing removal" >&2
      alias_rc=1
    fi
  fi
  if (( down_rc == 0 && alias_rc == 0 )) && [[ "$fixture" == "$RUNNER_TEMP"/arova-local-quickstart.* && -d "$fixture" && ! -L "$fixture" ]]; then
    rm -rf -- "$fixture"
  fi
  if (( rc == 0 && down_rc != 0 )); then rc=$down_rc; fi
  if (( rc == 0 && alias_rc != 0 )); then rc=$alias_rc; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

password="$(openssl rand -hex 32)"
[[ "$password" =~ ^[0-9a-f]{64}$ ]] || fail "invalid fixture password"
(
  set -C
  printf 'COMPOSE_PROJECT_NAME=%s\nPOSTGRES_PASSWORD=%s\nAROVA_ATTACHMENTS_DIR="%s"\n' \
    "$project" "$password" "$attachments" > .env
)
env_created=1
"${stack[@]}" config --quiet
[[ "$("${stack[@]}" config --services | sort)" == $'app\ndb' ]] || fail "worker was configured without its profile"
"${stack[@]}" config --format json | python3 -c '
import json, re, sys
c=json.load(sys.stdin); app=c["services"]["app"]; db=c["services"]["db"]; env=app["environment"]
assert c["name"] == sys.argv[1]
assert re.fullmatch("[0-9a-f]{64}", db["environment"]["POSTGRES_PASSWORD"])
assert env["DATABASE_URL"] == "postgresql://arova:" + db["environment"]["POSTGRES_PASSWORD"] + "@db:5432/arova"
assert env["SCHEDULER_WORKER"] == "off" and env["REQUIRE_SIGNIN"] == "0"
assert env["CRON_SECRET"] == "" and env["AROVA_SANDBOX_PROVIDER"] == ""
assert not any(env.get(k) for k in ("PROVIDERS","OPENAI_API_KEY","XAI_API_KEY","AUTH_PROVIDERS"))
assert len(app["ports"]) == 1 and app["ports"][0]["host_ip"] == "127.0.0.1" and str(app["ports"][0]["published"]) == "3000"
assert not db.get("ports")
assert c["volumes"]["arova-db"]["name"] == sys.argv[1] + "_arova-db"
assert any(v["type"]=="bind" and v["source"]==sys.argv[2] and v["target"]=="/app/.data/attachments" and not v.get("bind",{}).get("create_host_path",False) for v in app["volumes"])
' "$project" "$attachments"
docker tag "$source_id" "$image"
alias_created=1

# The same image already built by CI; boot through the exact documented 3-file stack.
"${stack[@]}" up -d --no-build --wait --wait-timeout 180 db app
[[ "$("${stack[@]}" ps --all --services | sort)" == $'app\ndb' ]] || fail "unexpected service or worker container"
app="$("${stack[@]}" ps -q app)"
db="$("${stack[@]}" ps -q db)"
[[ "$app" =~ ^[0-9a-f]+$ && "$db" =~ ^[0-9a-f]+$ ]] || fail "missing app or database container"
[[ "$(docker inspect --format '{{.Image}}' "$app")" == "$source_id" ]] || fail "app started from an unexpected image"
docker inspect --format '{{json .NetworkSettings.Ports}}' "$app" | python3 -c '
import json,sys
p=json.load(sys.stdin); assert p["3000/tcp"] == [{"HostIp":"127.0.0.1","HostPort":"3000"}]
assert not any(v for k,v in p.items() if k!="3000/tcp")
'
docker inspect --format '{{json .NetworkSettings.Ports}}' "$db" | python3 -c 'import json,sys; assert not any(json.load(sys.stdin).values())'
docker inspect --format '{{json .Mounts}}' "$app" | python3 -c '
import json,sys
assert any(m["Type"]=="bind" and m["Source"]==sys.argv[1] and m["Destination"]=="/app/.data/attachments" for m in json.load(sys.stdin))
' "$attachments"

for endpoint in ready health; do
  curl -fsS --max-time 15 "http://127.0.0.1:3000/api/$endpoint" |
    python3 -c 'import json,sys; assert json.load(sys.stdin) == {"ok": True}'
done
curl -fsS --max-time 15 http://127.0.0.1:3000/ >/dev/null
[[ "$("${stack[@]}" exec -T -e PGCONNECT_TIMEOUT=5 db psql -X -v ON_ERROR_STOP=1 -U arova -d arova -Atqc 'SELECT count(*) FROM public.worker_heartbeats')" == 0 ]] || fail "worker heartbeat present"
echo "PASS fresh local-only Compose overlay, host HTTP readiness/health/workbench and worker absent"

# Exercise the documented down (no --volumes), then prove storage still exists.
printf 'local-demo synthetic mount marker\n' > "$attachments/fixture-only-marker"
"${stack[@]}" down --timeout 10
[[ "$(docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "${project}_arova-db")" == "$project" ]] || fail "local demo down removed or changed the database volume"
[[ -f "$attachments/fixture-only-marker" ]] || fail "local demo down removed attachment directory"
echo "PASS ordinary local demo shutdown preserves database volume and host attachments"
