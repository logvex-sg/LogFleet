#!/usr/bin/env bash
set -euo pipefail
source_dir="${1:-}"
destination="${BLOCKFLEET_HOME:-$HOME/.local/share/blockfleet-core}"
if [[ -z "$source_dir" || ! -f "$source_dir/profiles.json" ]]; then echo 'Usage: ./restore.sh BACKUP_DIRECTORY (containing profiles.json)' >&2; exit 1; fi
if [[ -e "$destination" ]]; then echo "Stop BlockFleet and move the existing data directory first: $destination" >&2; exit 1; fi
mkdir -p -- "$(dirname "$destination")"
cp -a -- "$source_dir" "$destination"
chmod 700 "$destination"
echo "Data restored: $destination"
