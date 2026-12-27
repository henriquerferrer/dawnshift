# F1.23 — the shared database (plan)

- [x] Acceptance tests at the layer each criterion names
- [x] Migration 2: `changes`, `commands`, `runner_status`
- [x] `src/core/`: signals and the watcher, commands, the runner's heartbeat
- [x] `src/runner/main.ts`: the lock, recovery, the heartbeat, carrying out commands
- [x] The app: `/api/events`, `src/app/live.ts`, TanStack Query, a stand-in page at `/`
- [x] The recipes `dev` (both programs) and `start-runner`
- [x] Break the rules once and see their tests fail
