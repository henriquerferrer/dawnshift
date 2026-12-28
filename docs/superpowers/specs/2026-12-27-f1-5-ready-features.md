# F1.5 — the features that are ready (spec)

The item file `roadmap/F1.5.md` is the spec; this note adds what it leaves open.

## Data model (migration 4)

`features (project_id, list, read_at, reason)`, one row for each project. `list` is the last list
that could be read, as JSON, and `read_at` when that was. `reason` says why the latest try failed
and is empty when it did not. The database refuses a list without its time, and a row with neither
a list nor a reason. The runner writes it; the app reads it.

## Boundaries

- The clone is rebuilt for each reader: git's index is dropped, the files are removed and the
  branch is written out again. `.claude/sweap-merge/` and the branches are left alone.
- What runs in the clone gets a fixed environment: a fixed `PATH`, no `HOME`, no login, no git
  settings of the computer, hooks off and links as text files.
- The programs run there are git and Dawnshift's own copies of sweap's two scripts.
- `backlog.dir` comes from the project, so a path that leaves the project is refused. It is read by
  `audit-gate.sh`'s own line, so the folder that is checked is the one the script works on.
- The scripts are not run on a file that names another one by a path with `../` in it.
- An item file's header is read as the scripts read it, so that a status or a dependency they accept
  is not missed here. Only a status read as `todo` can be `ready`.
- `checkout` comes from `projects.json`, and its files are deleted, so it has to be in the data
  folder, and a folder that has files and is not a clone is left alone.
- A program in the clone gets five minutes, so a dead network does not hold the turn for good.

## Where each criterion is checked

| Criterion | Test |
|---|---|
| reasons, order, the lint, audits, hand-offs, hostile scripts, commands in an audit record, links | `src/runner/projects/features.test.ts` |
| the clone is right again, taking turns, a failing fetch, settings from outside | `src/runner/projects/checkout.test.ts` |
| when a save signals; the last list, its time and the reason | `src/core/features.test.ts` |
| the same with real fetches; at start, every ten minutes, on a command | `src/runner/projects/refresh.test.ts` |
| `projects.json` | `src/runner/projects/project.test.ts` |
| agreement with `sweap-frontier` | by hand, see the item's notes |
