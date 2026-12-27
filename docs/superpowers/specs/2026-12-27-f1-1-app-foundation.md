# F1.1 — app foundation (spec)

The item file `roadmap/F1.1.md` is the spec; this note adds what it leaves open.

## Data model

One SQLite file, `dawnshift.db`, in the data folder. Migration 1 creates `meta (key, value)`,
which holds the database's `mode`. The schema number is SQLite's `user_version`: a database at
n has had the first n entries of `MIGRATIONS`. Reading the number, checking the mode, the missing
migrations and the new number are one immediate transaction, so two programs that open a new file
together do not both create it.

## Boundaries

- Outside `write`, a connection from `openDb` is in SQLite's `query_only` state, so a stray change
  fails instead of skipping the rule.
- An import of `src/core/db/` or a `*.server.*` file that ends up in the page fails the build.
- `scripts/start-app.ts` opens the database before it loads the built app, so a database this
  version cannot use stops the start. It closes it again first, because the build carries its own
  copy of SQLite and two copies in one process must not hold the same file.

## Where each criterion is checked

| Criterion | Test |
|---|---|
| schema, second open, failed migration, newer schema, other mode | `src/core/db/open.test.ts` |
| two processes opening and writing | `src/core/db/two-processes.test.ts` |
| health before and after a kill; address and port; the page | `e2e/app.spec.ts` |
| a page component that imports the database | `test/import-protection.test.ts` |
| data folder and settings | `src/core/settings.test.ts` |
| the dev server's port | `test/dev-server.test.ts` |
