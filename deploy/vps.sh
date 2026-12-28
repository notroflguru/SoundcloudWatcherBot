#!/usr/bin/env bash
set -euo pipefail
umask 077
mode=$1
image=$2
root=/opt/sc-vps
name=sc-vps
[[ $image =~ ^sc-vps:[0-9a-f]{40}$ ]]
# Local root-owned guard settings are never part of the application image.
source /etc/sc-vps.conf
previous=''
guard() {
  [[ $(hostname) == "${EXPECTED_HOST:?}" && $(uname -m) == x86_64 ]]
  for c in ${PROTECTED_CONTAINERS:?}; do
    [[ $(docker inspect -f '{{.State.Running}}' "$c") == true ]]
  done
  curl -fsS --max-time 10 "${HEALTH_URL:?}" -o /dev/null
}
validate_state() {
  python3 - "$1" <<'PY'
import json,sys
with open(sys.argv[1]) as f:
    state=json.load(f)
if not isinstance(state.get('profiles'),dict) or not isinstance(state.get('queue'),list):
    sys.exit('Bad state file')
for p in state['profiles'].values():
    if not isinstance(p.get('chats'),list) or not p['chats']:
        sys.exit('Bad subscription')
PY
}
guard
awk '/MemAvailable:/ {print "Available KiB:",$2; exit ($2 < 819200)}' /proc/meminfo
df -Pm /var/lib/docker | awk 'NR==2 {print "Free MiB:",$4; exit ($4 < 4096)}'
[[ $mode != Check ]] || exit 0
exec 9>/run/sc-vps.lock
flock -n 9
if [[ $mode == Stage ]]; then
  docker load
  docker image inspect "$image" --format '{{.Id}}'
  guard
fi
docker image inspect "$image" >/dev/null
docker network inspect sc-vps-net >/dev/null 2>&1 || docker network create sc-vps-net
telegram=()
if ! curl -fsS --connect-timeout 4 --max-time 7 https://api.telegram.org/ -o /dev/null; then
  telegram=(--add-host "api.telegram.org:${TELEGRAM_FALLBACK_IP:?}")
  echo "Testing Telegram fallback for sc-vps only"
fi
docker run --rm --init --network sc-vps-net "${telegram[@]}" --memory 192m --cpus 0.45 "$image" node --input-type=module -e '
  await Promise.all(["api.telegram.org","soundcloud.com"].map(async host => {
    try {
      const r = await fetch("https://"+host+"/", {redirect:"manual",signal:AbortSignal.timeout(15000)})
      console.log(host,r.status)
      await r.body?.cancel()
      if (r.status >= 400) process.exitCode = 1
    } catch (e) {
      console.error(host,e.cause?.code || e.name)
      process.exitCode = 1
    }
  }))'
[[ $mode != Stage && $mode != Probe ]] || exit 0
names=$(docker ps -a --format '{{.Names}}')
if grep -Exq 'sc-monitor|sc-vps-old' <<<"$names"; then
  echo 'Check existing deployment first' >&2
  exit 1
fi
if [[ $mode == Install ]]; then
  [[ ! -e $root ]] && ! grep -Fxq "$name" <<<"$names" || exit 1
  tmp=$(mktemp -d /opt/.sc-vps.XXXXXXXX)
  trap 'rm -rf -- "$tmp"' EXIT
  read -r token
  [[ $token =~ ^[0-9]+:[a-zA-Z0-9_-]+$ ]]
  printf 'BOT_TOKEN=%s\nDEV_MODE=false\n' "$token" >"$tmp/.env"
  install -d -m 700 -o 1000 -g 1000 "$tmp/data"
  base64 -d >"$tmp/data/state.json"
  chown 1000:1000 "$tmp/data/state.json"
  docker run --rm --network none --memory 128m -v "$tmp/data:/app/data:ro" "$image" node -e 'const s=require("./data/state.json"); if(!s.profiles || !Array.isArray(s.queue)) process.exit(1)'
  docker run --rm --network sc-vps-net "${telegram[@]}" --memory 128m --env-file "$tmp/.env" "$image" node --input-type=module -e '
    import {Bot} from "grammy"
    try {
      const api = new Bot(process.env.BOT_TOKEN).api
      await api.getMe()
      if ((await api.getWebhookInfo()).url) throw Error()
      console.log("Telegram authentication OK, no webhook")
    } catch { console.error("Check Telegram credentials, connection and webhook"); process.exit(1) }'
  mv -T "$tmp" "$root"
  trap - EXIT
elif [[ $mode == Update ]]; then
  previous=$(docker inspect -f '{{.Config.Image}}' "$name")
  [[ $(docker inspect -f '{{index .Config.Labels "sc.production"}}' "$name") == yes ]]
  [[ $(docker inspect -f '{{range .Mounts}}{{.Source}}:{{.Destination}}{{end}}' "$name") == "$root/data:/app/data" ]]
  [[ -s $root/.env && -f $root/data/state.json && ! -L $root/data/state.json ]]
  validate_state "$root/data/state.json"
  guard
  docker stop -t 60 "$name"
  docker rename "$name" "$name-old" || { docker start "$name"; exit 1; }
elif [[ $mode == Retry ]]; then
  ! grep -Fxq "$name" <<<"$names" || exit 1
  [[ -s $root/.env && -s $root/data/state.json ]]
else exit 1
fi
rollback() {
  if [[ $(docker inspect -f '{{index .Config.Labels "sc.production"}}' "$name" 2>/dev/null || true) == yes ]]; then
    docker rm -f "$name"
  fi
  if [[ $mode == Update ]]; then
    docker rename "$name-old" "$name"
    docker start "$name"
  fi
}
trap rollback EXIT
validate_state "$root/data/state.json"
install -d -m 700 "$root/backups"
backup=$(mktemp "$root/backups/state-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX.json")
cp "$root/data/state.json" "$backup"
cmp "$root/data/state.json" "$backup"
validate_state "$backup"
echo "Verified backup: $backup"
docker run -d --name "$name" --label sc.production=yes --network sc-vps-net \
  --init --restart unless-stopped --memory 512m --memory-swap 640m --cpus 0.45 \
  --pids-limit 160 --shm-size 128m --log-opt max-size=5m --log-opt max-file=2 \
  "${telegram[@]}" --env-file "$root/.env" -v "$root/data:/app/data" "$image"
for i in {1..45}; do
  sleep 2
  [[ $(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$name") == 'true 0' ]] || exit 1
  if docker logs --tail 100 "$name" 2>&1 | grep -Eq '^Monitoring started( \(DEV_MODE\))?$'; then
    sleep 12
    [[ $(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$name") == 'true 0' ]] || exit 1
    guard
    validate_state "$root/data/state.json"
    trap - EXIT
    if [[ $mode == Update ]]; then
      docker rm "$name-old"
      if [[ $previous != "$image" ]]; then
        docker exec "$name" node src/update.js "${image#sc-vps:}" || echo 'Admin notification failed' >&2
      fi
    fi
    echo "DEPLOY_OK $image"
    exit 0
  fi
done
exit 1
