#!/usr/bin/env bash
# Run one of DeskDeck's scripts with Windows' own Node (from a WSL terminal), so it sees the real PC.
#   scripts/win.sh agent/install.ts              install or update the copy that starts with Windows
#   scripts/win.sh agent/main.ts --port 8770     run the agent from this folder, in this terminal
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if ! command -v node.exe >/dev/null 2>&1; then
  echo "node.exe not found: install Node.js 24+ on Windows (winget install OpenJS.NodeJS.LTS)" >&2
  exit 1
fi
cd /mnt/c   # a Windows working directory; UNC paths upset cmd and PowerShell
script="$1"; shift
exec node.exe "$(wslpath -w "$ROOT/$script")" "$@"
