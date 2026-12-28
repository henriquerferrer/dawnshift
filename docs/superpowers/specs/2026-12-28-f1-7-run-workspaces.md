# F1.7 — each run works in its own copy (spec)

The item file `roadmap/F1.7.md` is the spec; this note adds what it leaves open.

## Folders

```
<workDir>/<project>/run-<id>/   owner         which run this is
                                in/           run.bundle, review.diff; written by Dawnshift
                                out/          run.bundle; written inside
                                build/        repo, home, cache
                                review-<n>/   repo, home, cache
<data folder>/bundles/          run-<id>.bundle   the commits of a stopped run
                                run-<id>.taking/  only during `takeOut`
```

- Feature ids are not part of a path. In the branch name, what git could refuse becomes `-`.
- The work folder may be a link, as to another disk. Below it, a link or a file in the place of a
  folder is refused, before anything is created behind it.
- The work folder and the data folder may not contain each other, also not through links: the data
  folder holds the Claude token, and the work folder is what containers mount.

## Commits

- `sendIn` creates the run's branch from the default branch the first time. In `build`, a script
  brings `origin/*` up to date and moves the run's branch on only when Dawnshift's has commits it
  lacks; what is not committed stays. In a review, it is a `git clone`.
- `review.diff` is `git diff-tree` from the commit where the branch and the default branch last met
  to the commit that was sent. Beside the options the item names, `--ignore-submodules=none` keeps
  a project's `.gitmodules` from hiding a change.
- `takeOut`: open without following links or waiting; plain file and size; copy; the header has to
  be exactly the one for this branch with its whole history; fetch into an empty repository with
  each object checked; the commit has to contain the branch as it was; fetch from there into the
  checkout.

## Boundaries

- Git runs in `repo` only through `inside`. On the host, `folders.ts` and `commits.ts` look at
  whether `repo` is a folder, and remove it.
- Git in Dawnshift's checkout goes through `git` and `runIn` of `checkout.ts`, in a turn.
- Removing makes folders writable first, because Go's module cache is read-only. The programs are
  the system's `chmod -R` and `rm -rf`, which do not follow the links they find.

## Where each criterion is checked

| Criterion | Test |
|---|---|
| feature ids; links; a crash; removal | `src/runner/workspace/folders.test.ts` |
| round trip; planted programs; refused bundles; rewritten history; the reviewer's copy and diff; the kept bundle | `src/runner/workspace/commits.test.ts` |
| `workDir` | `src/core/settings.test.ts`, `src/runner/workspace/folders.test.ts` |
| when a workspace is removed | `src/runner/loop/engine.test.ts`, `src/runner/loop/restart.test.ts` |
