#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a<22||(a===22&&b<13)?1:0)'; then
  echo 'Node.js 22.13+ required.' >&2
  exit 1
fi

if [[ "${1:-}" == --help ]]; then
  exec node src/cli.js "$@"
fi

if ! node src/cli.js --doctor >/dev/null 2>&1; then
  if ! command -v npm >/dev/null; then
    echo 'npm required.' >&2
    exit 1
  fi
  if [[ -f package-lock.json ]]; then
    npm ci --no-audit --no-fund
  else
    npm install --no-audit --no-fund
  fi
  node src/cli.js --doctor
fi

if [[ "${1:-}" == --cli ]]; then
  shift
  exec node src/cli.js "$@"
fi

if [[ $# -gt 0 ]]; then
  exec node src/cli.js "$@"
fi

if ! python3 -c 'import tkinter' >/dev/null 2>&1; then
  echo 'Install python3-tk: sudo apt install python3-tk' >&2
  exit 1
fi

exec python3 desktop.py
