# Scaffolded by sweap's /sweap:init (copy-generalized from the
# agentic-ci convention). Single source of truth for "how to run X" — both
# locally and in CI. Recipe NAMES are the contract the pipeline (CLAUDE.md's
# sweap config, .github/workflows/*.yml) depends on — keep them stable.

set shell := ["bash", "-uc"]

default: lint typecheck

lint:
    pnpm exec biome ci .
    node scripts/check-ui-values.ts

typecheck:
    pnpm exec tsc --noEmit

# Rewrite files to the project format.
fmt:
    pnpm exec biome check --write .

# Unit + integration tests. A separate `e2e` recipe below covers end-to-end.
test *args:
    pnpm exec vitest run {{ args }}

# Browser tests, against the app as it is built and started for real.
e2e *args: build
    pnpm exec playwright test {{ args }}

# The app with live reload and the runner, on the data folder and port of the settings.
dev:
    #!/usr/bin/env bash
    # Vite runs in the background too, so that a SIGTERM to just ends it as well as the runner.
    trap 'kill $(jobs -p) 2>/dev/null; wait' EXIT
    node src/runner/main.ts &
    # Vite stops when its input ends, and a background job gets an empty one unless told otherwise.
    pnpm exec vite dev <&0 &
    wait $!

# Each shared control in each of its states, for development. Not part of the app.
gallery:
    pnpm exec vite dev --config vite.gallery.config.ts

# Builds the app into .output/, with the package version and commit it reports.
build:
    pnpm exec vite build

# Runs the built app.
start:
    node scripts/start-app.ts

# Shows the screens with a made-up project whose runs follow a script. Touches nothing real, so it
# has a build of its own: the services may be running from the one in .output/.
demo:
    node scripts/demo.ts

# Builds the Docker image that agents work in, unless this version of it is there.
agent-image:
    node src/runner/container/docker.ts

# Runs the runner.
start-runner:
    node src/runner/main.ts

# Sets Dawnshift up on this Mac, and starts the app and the runner as services. Can be run again.
install-service *args:
    bash scripts/install-service.sh {{ args }}

# Updates Dawnshift on this Mac to the newest version, and goes back when that does not work.
update:
    bash scripts/update.sh

# Looks for what is missing on this Mac, and says how to fix it.
doctor:
    node src/cli/main.ts doctor

# Meta recipes for agent ergonomics — keep these names; CI and the playbook
# depend on them. `ci-local` is the full gate: CLAUDE.md's sweap config sets
# `verify.e2e` (the command CI runs as the authoritative merge gate) to something
# that spans the whole gate, not just the `e2e` recipe — e.g. `just ci-local`, or
# `just test && just e2e`. Agents do NOT run it locally per item: they run what
# their change touched, and CI runs this.
ci-local:
    just lint
    just typecheck
    just test
    just e2e

ci-replay JOB:
    just {{ JOB }}

# Convenience wrappers around the sweap merge driver, for a human at a terminal.
# They are NOT the primary surface: the driver's own name is, because the sweap
# plugin puts its `bin/` on the Bash tool's PATH while it is enabled, so a
# session types `sweap-merge watch <n>` directly and the project allowlists
# `Bash(sweap-merge:*)` — one stable string, no path with a commit sha in it.
# The driver is NOT vendored into .github/scripts/ like audit-gate.sh: it
# resolves the merge gate and the post-merge hooks from its own directory, so
# it must run from the plugin dir beside its siblings. `bin/` gives it a stable
# name without moving the script out of the plugin.

# Merge a PR through the sweap merge driver: waits on the base branch's expected checks pinned to this head, runs the merge gate, merges, runs the post-merge hooks. One terminal word.
merge PR:
    @command -v sweap-merge >/dev/null 2>&1 || { echo "sweap-merge is not on PATH — the sweap plugin is not installed/enabled in this repo. Run: claude plugin update sweap@sweap --scope project, and restart the session."; exit 1; }
    @sweap-merge watch {{ PR }}

# Report what the merge driver is doing — every watched PR, or just one.
merge-status PR="":
    @command -v sweap-merge >/dev/null 2>&1 || { echo "sweap-merge is not on PATH — the sweap plugin is not installed/enabled in this repo. Run: claude plugin update sweap@sweap --scope project, and restart the session."; exit 1; }
    @sweap-merge status {{ PR }}

# Internal — invoked by ci.yml. Emits the agent-parseable JSON status block
# documented in CLAUDE.md's CI section. `.github/scripts/ci-status.sh` and
# `ci-summary.sh` are not shipped by the scaffold (they're stack-specific) —
# so this project keeps its own.
_ci-status JOB STATUS:
    bash .github/scripts/ci-status.sh {{ JOB }} {{ STATUS }}

_ci-summary:
    bash .github/scripts/ci-summary.sh
