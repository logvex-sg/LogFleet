#!/usr/bin/env bash
set -euo pipefail
source_dir="${BLOCKFLEET_HOME:-$HOME/.local/share/blockfleet-core}"
destination="${1:-}"
if [[ -z "$destination" ]]; then echo 'Usage: ./backup.sh DESTINATION_DIRECTORY' >&2; exit 1; fi
if [[ ! -d "$source_dir" ]]; then echo "Data directory missing: $source_dir" >&2; exit 1; fi
if [[ -e "$destination" ]]; then echo "Destination already exists: $destination" >&2; exit 1; fi
cp -a -- "$source_dir" "$destination"
echo "Backup created: $destination"
