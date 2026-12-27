#!/usr/bin/env bash
set -euo pipefail
repo=${1:?}
sha=${2:?}
root=/opt/sc-monitor
name=sc-monitor
image="$name:$sha"
url="https://github.com/$repo.git"

deploy() {
  # Never overlap Telegram pollers or give them concurrent access to state.json.
  local old=false previous=''
  if docker container inspect "$name" >/dev/null 2>&1; then
    previous=$(docker inspect -f '{{.Config.Image}}' "$name")
    docker stop -t 60 "$name" >/dev/null
    docker rename "$name" "$name-backup" || { docker start "$name"; return 1; }
    old=true
  fi
  if docker run -d --init --restart unless-stopped --name "$name" \
      --env-file "$root/.env" --mount "type=bind,src=$root/data,dst=/app/data" \
      --log-opt max-size=5m --log-opt max-file=2 "$image" >/dev/null; then
    for ((i=0;i<45;i++)); do
      sleep 2
      [[ $(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$name") == 'true 0' ]] || break
      if docker logs --tail 100 "$name" 2>&1 | grep -q '^Monitoring started'; then
        if $old; then
          docker rm "$name-backup" >/dev/null
          if [[ "$previous" =~ ^sc-monitor:[0-9a-f]{40}$ && "$previous" != "$image" ]]; then
            docker image rm "$previous" >/dev/null || true
          fi
        fi
        echo "DEPLOY_OK $sha"
        return 0
      fi
    done
  fi
  docker rm -f "$name" >/dev/null 2>&1 || true
  if $old; then
    docker rename "$name-backup" "$name"
    docker start "$name" >/dev/null
  fi
  echo 'Startup failed' >&2
  return 1
}

main() {
  [[ -s "$root/.env" && -d "$root/data" ]]
  exec 9>"$root/deploy.lock"
  flock -n 9
  if docker container inspect "$name-backup" >/dev/null 2>&1; then
    echo 'Inspect previous interrupted rollout before continuing' >&2
    exit 1
  fi
  work=$(mktemp -d)
  trap 'rm -rf -- "$work"' EXIT
  export GIT_TERMINAL_PROMPT=0
  git clone --quiet --single-branch --depth 1 --branch main "$url" "$work"
  if [[ $(git -C "$work" rev-parse HEAD) != "$sha" ]]; then
    echo "SUPERSEDED $sha"
    exit 0
  fi
  docker build --quiet -t "$image" "$work"
  deploy
}

if [[ ${BASH_SOURCE[0]:-} == "$0" || -z ${BASH_SOURCE[0]:-} ]]; then main; fi
