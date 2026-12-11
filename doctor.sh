#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node src/cli.js --doctor
if command -v python3 >/dev/null && python3 -c 'import tkinter' >/dev/null 2>&1; then
  echo 'Python Tkinter available'
else
  echo 'Install Python 3 and python3-tk for the desktop application.' >&2
  exit 1
fi
