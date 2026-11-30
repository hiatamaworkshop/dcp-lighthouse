# Resident lighthouse server that takes your own test runs (ROADMAP C37).
#
#   LIGHTHOUSE_PROFILE=test-stream  LIGHTHOUSE_SOURCE=ingest  LIGHTHOUSE_PERSIST_HISTORY=10
#   LIGHTHOUSE_INGEST_LOG=data/ingest/builds.jsonl  (accepted builds survive a restart)
#   LIGHTHOUSE_INGEST_LOG_KEEP_HOURS=168             (older builds folded into a checkpoint, C38)
#   LIGHTHOUSE_RELATIVE_BURST=1                      (relative failure bursts also replay grouped, C39)
#   LIGHTHOUSE_ALL_PASS_NULL=1                       (#regroup replays score all-pass references, C41)
#
# Start it without a console window — a visible window gets closed as clutter, and that kills the
# server with 0xC000013A (2026-09-30, the Wikimedia collector). For a Task Scheduler action, or by hand:
#   conhost.exe --headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File <this file> [-Port 3001] [-Node <node.exe>]
#
# Build first (`npm run build` in server/): this runs dist/index.js as it is.
# node runs in the foreground so the task's state follows the server's. Each start gets its own log
# pair under data/logs/ (nothing is overwritten), and the PID goes to data/lighthouse-ingest.pid, so
#   Stop-Process -Id (Get-Content data\lighthouse-ingest.pid)
# stops it (stopping the task alone may leave node running).
#
# Then send a project's tests to it with LIGHTHOUSE_INGEST_URL=http://localhost:<Port> set
# (server/scripts/lighthouse-test.mjs; `npm test` in server/ already goes through it).
#
# The default -Node is the real node.exe (`process.execPath`), not what `node` resolves to: under nvm
# for Windows that is a shim that starts the real node as its child, so the PID written below was the
# shim's, Stop-Process killed only the shim, and the server kept port 3001 (2026-11-28: a "restart"
# failed with EADDRINUSE and the old process went on answering).
#
# The last two go together (ROADMAP C43, the user's decision, 2026-11-30): C39 finds a burst in the
# coarse view and C41 lets its replay name the job when that job's reference is all pass. Both use lines
# set on other streams, not measured on this one (/status says so). The view still keeps only 34 h, so
# after a longer gap between runs it is blind until enough hours have builds again; /persistence is not.
#
# -KeepHours (ROADMAP C38): at each start, builds older than this are folded into a checkpoint at the
# head of builds.jsonl, so it stops growing (~5 MB a day) without changing what is announced. A week
# keeps the raw builds for a look back; the server refuses less than the 34 h the live view scores against.
param(
  [int]$Port = 3001,
  [int]$KeepHours = 168,
  [string]$Node = (& (Get-Command node -ErrorAction Stop).Source -p "process.execPath")
)
$ErrorActionPreference = "Stop"
$server = Split-Path -Parent $PSScriptRoot
$repo = Split-Path -Parent $server
$logDir = Join-Path $repo "data\logs"
New-Item -ItemType Directory -Force $logDir | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"

$env:LIGHTHOUSE_PROFILE = "test-stream"
$env:LIGHTHOUSE_SOURCE = "ingest"
$env:LIGHTHOUSE_PERSIST_HISTORY = "10"
$env:LIGHTHOUSE_INGEST_LOG = Join-Path $repo "data\ingest\builds.jsonl"
$env:LIGHTHOUSE_INGEST_LOG_KEEP_HOURS = "$KeepHours"
$env:LIGHTHOUSE_RELATIVE_BURST = "1"
$env:LIGHTHOUSE_ALL_PASS_NULL = "1"
$env:PORT = "$Port"

$p = Start-Process -FilePath $Node -ArgumentList "dist/index.js" `
  -WorkingDirectory $server -NoNewWindow -PassThru `
  -RedirectStandardOutput (Join-Path $logDir "lighthouse-ingest-$stamp.out.log") `
  -RedirectStandardError (Join-Path $logDir "lighthouse-ingest-$stamp.err.log")
$null = $p.Handle  # without this, ExitCode reads back empty after the process exits
Set-Content (Join-Path $repo "data\lighthouse-ingest.pid") $p.Id
$p.WaitForExit()
exit $p.ExitCode
