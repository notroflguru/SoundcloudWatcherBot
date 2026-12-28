#!/usr/bin/env bash
set -euo pipefail
# Only simulated Docker calls and temporary files. No server, network or token.
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export tmp
mkdir -p "$tmp/data"
echo 'BOT_TOKEN=fake' >"$tmp/.env"
echo '{"profiles":{"test":{"chats":[42]}},"queue":[]}' >"$tmp/data/state.json"
cp "$tmp/data/state.json" "$tmp/expected"
sed -e 's|^root=/opt/sc-vps$|root=$tmp|' \
    -e 's|^source /etc/sc-vps.conf$|EXPECTED_HOST=$(hostname); PROTECTED_CONTAINERS=other; HEALTH_URL=https://example.org|' \
    -e 's|^exec 9>/run/sc-vps.lock|exec 9>"$tmp/lock"|' \
    -e '/^awk .*meminfo/d' -e '/^df -Pm/d' deploy/vps.sh >"$tmp/script"
sleep() { :; }
curl() { :; }
flock() { :; }
uname() { echo x86_64; }
docker() {
  echo "$*" >>"$tmp/events"
  case "$1" in
    inspect)
      case "$3" in
        *RestartCount*) echo 'true 0' ;;
        *Config.Image*) echo sc-vps:previous ;;
        *Running*) echo "$guard" ;;
        *Mounts*) echo "$tmp/data:/app/data" ;;
        *Labels*) echo yes ;;
      esac ;;
    logs) echo 'Monitoring started' ;;
    run) if [[ $2 == -d && $fail == yes ]]; then return 1; fi ;;
    ps) echo sc-vps ;;
  esac
}
export -f sleep curl flock uname docker
export guard=true fail=no
run() { bash "$tmp/script" Update sc-vps:0123456789012345678901234567890123456789; }
run
grep -q '^rm sc-vps-old$' "$tmp/events"
grep -q '^exec sc-vps node src/update.js ' "$tmp/events"
cmp "$tmp/expected" "$tmp"/backups/*.json
fail=yes
if run; then exit 1; fi
grep -q '^start sc-vps$' "$tmp/events"
[[ $(grep -c '^exec ' "$tmp/events") == 1 ]]
cmp "$tmp/expected" "$tmp/data/state.json"
! grep -E '^(stop|start|rm|rename).*other' "$tmp/events" || exit 1
guard=false
: >"$tmp/events"
if run; then exit 1; fi
! grep '^stop ' "$tmp/events" || exit 1
echo 'VPS guard, backup and rollback checks passed'
