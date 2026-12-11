#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v node >/dev/null || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a<22||(a===22&&b<13)?1:0)'; then
  echo 'Install Node.js 22.13 or newer.' >&2
  exit 1
fi
if ! command -v npm >/dev/null; then
  echo 'Install npm for the current Node.js version.' >&2
  exit 1
fi
if [[ -f package-lock.json ]]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
./doctor.sh
