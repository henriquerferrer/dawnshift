# F1.21 — sweap's merge driver runs from Dawnshift (spec)

The item file `roadmap/F1.21.md` is the spec; this note adds what it leaves open.

## From the driver's line to an answer

| Word | Answer |
|---|---|
| `merged`, with exit code 0 | `merged` |
| `merging` | `merging` |
| `pending`, `green`, `superseded` | `again` |
| `missing`, `held-by:…` | `again`; `stuck` once it has been so for 30 minutes |
| `behind` | `behind` |
| `failed` | `code_failure` or `stuck`, see below |
| `undecidable`, `timed_out`, `attended`, anything else | `stuck` |

The 30 minutes are counted from a time in `.claude/sweap-merge/<pr>.waits-since`, which outlives a
restart. Any other word removes it, and so does the `stuck` itself, so that a Retry waits anew.

`failed` is a `code_failure` when both hold:

- the reason begins with the path of an expected workflow, which is how the driver reports a run;
- its notes show an expected run that completed with `failure`, and that was not run again since.
  A run counts as run again when it is in `reruns[].issued`. The driver lists the runs that GitHub
  refused to run again in `reruns[].runs` too.

GitHub is then asked for the failed jobs of those runs. A failed `review` without a verdict does not
count; when nothing else failed, the answer is `stuck`.

## Boundaries

- The scripts are `vendor/sweap/hooks/`. The driver finds the others beside itself, and clears its
  environment before it starts, except for a short list.
- Of that list it gets a `HOME` with nothing in it, and the login as `GH_TOKEN`.
- The clone says for itself that links are texts, that there are no hooks and no file-system
  monitor, and that git does not tidy up in the background.
- What the project has in `.claude/sweap-merge/` is not the driver's. While its default branch has
  files there, the driver does not run. They are found by name, as a Mac's disk compares names.
- `withFreshCheckout` removes such files at the start of a turn, by the lists of the clone's `HEAD`
  and of the default branch as it was last fetched: a checkout or a merge may have written them.
- A lease in that folder holds up a turn when its process lives and its last sign of life is
  between 0 and 130 seconds old, and for 5 minutes at most.
- The clone's turn is held from the fetch until the answer.

## Where each criterion is checked

| Criterion | Test |
|---|---|
| each word; an unknown one; 30 minutes | `src/runner/merge/driver.test.ts`, with a script in the driver's place |
| gate, closed, missing tool, red check, verdicts, reruns, restart, what the check reads, hostile scripts | the same file, with the copied scripts and a stand-in for `gh` |
| files of the project among the notes; how long a lease counts | the same file, and `src/runner/projects/checkout.test.ts` |
| no other way to merge | `test/merge-path.test.ts`, a search of the sources |
| sweap's own tests | `test/sweap.test.ts` |
