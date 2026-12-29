#!/bin/bash
# Sets Dawnshift up on this Mac, and starts the app and the runner as services of the logged-in user.
# It can be run again at any time. With --dry-run it prints what it would do, and does nothing.
# This part gets as far as Node needs; install-service.ts does the rest.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() {
  echo "$1" >&2
  exit 1
}

node="$(command -v node)" || fail 'Node is missing: run `brew install node@24`.'
version="$("$node" --version)"
[[ "$version" == v24.* ]] || fail "Dawnshift needs Node 24, and $node is $version."

echo '$ pnpm install --frozen-lockfile'
if [[ " $* " != *" --dry-run "* ]]; then
  command -v pnpm > /dev/null || fail 'pnpm is missing: run `corepack enable`, or `brew install pnpm`.'
  pnpm install --frozen-lockfile
elif [[ ! -d node_modules ]]; then
  fail 'The rest of a dry run needs the packages: run `pnpm install` first.'
fi

exec "$node" scripts/install-service.ts "$node" "$@"
