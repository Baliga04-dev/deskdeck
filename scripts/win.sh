#!/usr/bin/env bash
# Run the agent with Windows' own Node (from a WSL terminal), so it sees the real PC:
# CPU, GPU, media, volume, battery and OBS. Extra arguments pass through, e.g. --port 8770.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if ! command -v node.exe >/dev/null 2>&1; then
  echo "node.exe not found: install Node.js 24+ on Windows (winget install OpenJS.NodeJS.LTS)" >&2
  exit 1
fi
cd /mnt/c   # a Windows working directory; UNC paths upset cmd and PowerShell
exec node.exe "$(wslpath -w "$ROOT/agent/main.ts")" "$@"
