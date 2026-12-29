# F1.13 — pull request, checks and merge (spec)

The item file `roadmap/F1.13.md` is the spec; this note adds what it leaves open.

## A try of `publish`

In one turn with a freshly fetched clone:

1. The feature's file is compared with `feature_body`, and then the run's pull request is looked up. In
   this order, a merge in between is known as a merge and not taken for a change of the file. A pull
   request that has merged ends the stage as `done`, and `checks` tells the rest. A closed one is `stuck`,
   and so is one that somebody else opened from the run's branch into the default branch, because GitHub
   then refuses the run's own.
2. The branch on GitHub, read with `git ls-remote`, must be at `head_sha`, or at the commit of the run's
   own branch: a runner that was killed right after a push could not save what it had sent.
3. The commit must be the reviewed one, or lead to it by merges of the default branch. Dawnshift does each
   of those merges again and compares the folders, because such a commit could hold anything.
4. The default branch is merged in when the commit lacks it. A conflict is `findings` with the files.
5. `ownerOnly` and `mixedUp` look again, because the owner may have added a link or a file since.
6. What is new is searched for the two logins: files, names, and commits with their messages.
7. The commit is pushed, and `head_sha` saved.

After that turn, the pull request is opened if there is none, and the time of the push is read from
GitHub's list of activity on the branch. A run that was stopped meanwhile has its new pull request closed
right there.

## Whose pull request it is

On a public project anyone can open a pull request from a branch of the project itself, into any branch.
The run's own is the one that Dawnshift's account opened, from the run's branch in the project's own
repository, into the default branch. The driver merges into the branch that the pull request names, so the
look at all of this comes right before a tick, and once more after the driver says `merged`.

## A round of `checks` or `merge`

The file, the branch and the pull request are looked at as above. Then the driver is asked, and after ten
seconds the next round begins. While GitHub still shows an older commit on the pull request, the driver is
not asked. A Stop ends the driver at once.

When the file differs from the run's copy only by `status: done` and the pull request is still open, the
run's own merge may just not show there yet. The stage then looks up to 30 times more, without asking the
driver, before the run is `stuck`. `publish` leaves that to `checks`.

On its first look at a pull request, the driver takes whatever commit it sees. Before a tick, the commit that was
looked at is put into the driver's notes when they name none, so that it does not take one that somebody
pushed in between.

After `nothing_to_fix`, an event is noted before the driver is asked to run the check again. After a
runner that was killed in between, a refusal is not taken as an answer. When the check fails again the run
is `stuck`, and the owner's Retry gives the failure to a fixer.

The log of a failed job is cut after its last error, to 20,000 characters. A job that ran for a fork is
left out: a fork can have the same commit. When somebody else has a pull request from the run's own branch,
no log is given, only the names of the checks: GitHub does not say for which of the two a job ran.

## A stopped run

The loop closes the pull request, once no stage works on the run any more. It saves that as an event of
the new kind `closed`, and a run without this event is looked at again: after a minute, and when a runner
starts. A pull request that has merged makes the run `merged`. One that is closed already gets the comment
if it lacks it, because the try before may have ended between the two.

## Boundaries

- `src/runner/merge/github.ts` holds what is asked of GitHub's API, and `push.ts` beside it is what pushes.
- The login is in the environment of the one command that needs it. Git gives it to `https://github.com`.
- No commit of a run is checked out: merging is `git merge-tree`, `commit-tree` and `update-ref`.

## Where each criterion is checked

| Criterion | Test |
|---|---|
| one pull request, and a fix goes to the same one | `src/runner/stages/publish.test.ts` |
| the branch that is pushed; the default branch and a forced push are refused | the same |
| a commit with a login | the same |
| a conflict goes to `fix` | the same |
| a commit that no review approved, and a second and third `behind` | the same |
| the feature's file changes before the first push | the same |
| the feature's file changes between two ticks | `src/runner/stages/checks.test.ts` |
| logs, and who wrote a comment and when | the same |
| a failed check with nothing to fix | the same |
| someone else's commit | the same, and `publish.test.ts` |
| a pull request from a fork | `publish.test.ts`, `checks.test.ts` and `merge.test.ts` |
| a stranger's pull request from the run's own branch | the same three |
| a pull request that is made to go into another branch | `src/runner/stages/checks.test.ts` |
| the feature's file after the merge | `src/runner/stages/merge.test.ts` |
| a runner killed right after the merge | the same |
| Stop: with a pull request, without GitHub, while one is opened, during a merge | the same |
| when the loop closes and tries again | `src/runner/loop/engine.test.ts` |
