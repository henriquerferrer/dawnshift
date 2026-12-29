#!/bin/bash
# Updates Dawnshift to the newest version of its default branch, and undoes that when the new version
# does not work. This part finds Node; update.ts does the rest.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
source scripts/find-node.sh
[[ -d node_modules ]] || fail 'The packages are missing: run `pnpm install` first.'

exec "$node" scripts/update.ts "$node" "$@"
