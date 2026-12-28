#requires -Version 7.4
param(
  [ValidateSet('Check','Stage','Probe','Install','Update','Retry')] [string]$Mode='Check',
  [switch]$SingleInstanceConfirmed,
  [string]$Repo=(Split-Path -Parent $PSScriptRoot),
  [string]$Target=$env:SC_VPS_TARGET,
  [string]$Identity=$env:SC_VPS_IDENTITY
)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if (!$Target -or !$Identity) { throw 'Set SC_VPS_TARGET and SC_VPS_IDENTITY first (see deploy/VPS.md)' }
$sshArgs=@('-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','IdentitiesOnly=yes','-o','ConnectTimeout=10','-i',$Identity,$Target)
$code=(Get-Content -Raw "$PSScriptRoot/vps.sh").Replace("`r",'')
$encoded=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($code))
$sha=git -C $Repo rev-parse HEAD
if ($sha -notmatch '^[a-f0-9]{40}$') { throw 'Invalid revision' }
$image="sc-vps:$sha"
$remote='bash -c "$(echo '+$encoded+' | base64 -d)" sc '+$Mode+' '+$image
if ($Mode -eq 'Stage') {
  if (git -C $Repo -c core.fsmonitor=false status --porcelain -- src Dockerfile .dockerignore package.json package-lock.json) { throw 'Commit build inputs first' }
  ssh @sshArgs ($remote.Replace(' sc Stage ', ' sc Check '))
  docker build --platform linux/amd64 -t $image $Repo
  docker run --rm --init --network none --memory 512m --memory-swap 512m --cpus 0.45 --pids-limit 160 --shm-size 128m $image node --input-type=module -e 'import {chromium} from "playwright-core"; import "./src/bot.js"; const b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH}); try {const p=await b.newPage(); await p.setContent("<title>ready</title>"); if(await p.title()!=="ready") throw Error("Chromium failed"); console.log("Chromium OK")} finally {await b.close()}'
  docker image save $image | ssh @sshArgs $remote
} elseif ($Mode -in 'Check','Probe') {
  ssh @sshArgs $remote
} else {
  if (!$SingleInstanceConfirmed) { throw 'Stop other pollers and specify -SingleInstanceConfirmed' }
  if (Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object CommandLine -Match 'src[/\\]bot\.js') { throw 'Local bot running' }
  if ($Mode -eq 'Install') {
    ssh @sshArgs ($remote.Replace(' sc Install ', ' sc Probe '))
    $envLines=Get-Content "$Repo/.env"
    if ($envLines -match '^AZURE_STORAGE_CONNECTION_STRING=.+') { throw 'Azure storage configured' }
    $line=@($envLines -match '^BOT_TOKEN=\d+:[a-zA-Z0-9_-]+$')
    if ($line.Count -ne 1) { throw 'Check BOT_TOKEN' }
    $state=[Convert]::ToBase64String([IO.File]::ReadAllBytes("$Repo/data/state.json"))
    $payload=$line[0].Substring(10)+"`n"+$state
    $payload | ssh @sshArgs "tr -d '\r' | $remote"
  } else { ssh @sshArgs $remote }
}
