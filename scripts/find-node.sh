# shellcheck shell=bash
# For the scripts beside it, which source this. Sets `node` to the Node that Dawnshift is to run with.

fail() {
  echo "$1" >&2
  exit 1
}

node="$(command -v node)" || fail 'Node is missing: run `brew install node@24`.'
version="$("$node" --version)"
[[ "$version" == v24.* ]] || fail "Dawnshift needs Node 24, and $node is $version."
