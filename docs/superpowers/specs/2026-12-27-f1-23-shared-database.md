# F1.23 — the shared database (spec)

The item file `roadmap/F1.23.md` is the spec; this note adds what it leaves open.

## Data model (migration 2)

- `changes (seq, topic, id, at)`. `seq` is not reused after a row is removed. A watcher remembers
  the last `seq` it read and starts from the newest one.
- `commands (id, kind, payload, sent_at, withdrawn_at, claimed_at, answered_at, answer)`. A command
  is open while the last four are empty. Withdrawing, claiming and expiring each check that inside
  one `write`, so one of them wins. The database refuses a row that is withdrawn as well as claimed
  or answered. Payload and answer are JSON; the answer has the shape of `CommandAnswer`.
- `runner_status (id, version, beat_at)`, one row.

Times are epoch milliseconds.

## Boundaries

- The app sends and withdraws commands. Claiming, answering, recovery and the heartbeat are the
  runner's, though the functions sit in `src/core/`.
- `/api/events` sends a topic and an id. It has no access check until F1.4 puts one before it; until
  then the app is reachable on 127.0.0.1.
- The lock is on `runner.lock` in the data folder, taken before the database is opened, so a second
  runner does not touch the database.

## Where each criterion is checked

| Criterion | Test |
|---|---|
| signals across processes, the watcher's own process, a rollback | `src/core/changes.test.ts` |
| claiming, withdrawing, expiry | `src/core/commands.test.ts` |
| a kill between claiming and answering; a second runner | `src/runner/main.test.ts` |
| a command's answer; the notice; an idle stream; a change before the stream opens; a restart behind a proxy | `e2e/live.spec.ts` |
| what the app imports | `test/app-boundary.test.ts` |
| the heartbeat's 30 seconds | `src/core/runner-status.test.ts` |
| keep-alive, the check on the runner, cleaning up | `src/app/event-stream.server.test.ts` |
| which screens a topic affects, reconnecting | `src/app/live.test.ts` |
| `just dev` starts and ends both programs | `test/dev-server.test.ts` |
