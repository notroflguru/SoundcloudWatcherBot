#!/usr/bin/env bash
set -euo pipefail
source deploy/vm.sh owner/repo abc

# Exercise the switchover without a daemon, VM, credentials or Telegram calls.
sleep() { :; }
docker() {
  case "$1" in
    container) [[ "$existing" == true ]] ;;
    inspect) echo 'true 0' ;;
    logs) echo "$startup" ;;
    run) events+=" run"; [[ "$launch" == true ]] ;;
    *) events+=" $1" ;;
  esac
}
events=''
existing=false
launch=true
startup='Monitoring started'
deploy
[[ "$events" == ' run' ]]
existing=true
events=''
deploy
[[ "$events" == ' stop rename run rm' ]]
startup='Startup failed'
for launch in true false; do
  events=''
  if deploy; then exit 1; fi
  [[ "$events" == ' stop rename run rm rename start' ]]
done
echo 'Deployment tests passed'
