# F1.14 — the Project screen (spec)

The item file `roadmap/F1.14.md` is the spec; this note adds what it leaves open.

## What becomes of a press on Start

| What happens | What the page does |
|---|---|
| the runner starts the run | goes to the run |
| the runner refuses, because the feature is not ready or the project does not have it | the reason under the button; the row stays, also when the list has the feature elsewhere, until it is closed, another one is opened, or a list has the feature as done |
| the runner refuses, because the feature is done already | the same, but the row stays also when the list has the feature as done |
| the runner refuses for another reason | the reason under the button, for as long as the list has the feature as ready |
| 15 seconds without an answer, and the command is taken back | says that the runner is not answering and that nothing was started |
| the same, but the runner has the command | says that it takes longer than usual, and goes on waiting |
| the reply to taking it back is lost | asks again after two seconds |
| that reply does not come at all | goes on listening for the answer, and asks again after 15 seconds |
| the reply to Start itself is lost | says that it is not known whether the run starts |
| the owner goes to another screen first, also when that one is still loading | does not bring them to the run |

Check again goes the same way, with the command `refresh`.

## Decisions

- **A refusal names what was wrong with the feature** (`feature` in `CommandAnswer`: `not_ready`, `done` or
  `missing`), and has no such key when the reason is another. The page goes by that and not by the words.
- **The reading names the features that are done**, by the list or because a run has merged them since. So a
  merge counts the same whether a run of Dawnshift made it or not.
- **What was said of a press is forgotten when its row goes**, so it does not come back with the row.
- **A blur that leaves the element active does not count as losing the focus** (`src/app/focus.ts`): it is the
  tab or the window that lost it.
- **The app reads `projects.json` for the project's id and name.** The runner reads the same file before
  each refresh, so the two agree, and the database needs no new column. The check of the id and the name is
  shared (`ProjectName` in `src/core/project.ts`); the rest of the entry stays the runner's.
- **`/projects` leads on to the project**, as `/runs` will lead to a run. The navigation does not have to
  know the id, and a failure on the way has the usual failed screen with Retry.
- **One reading holds the lists, the runs and the open run**, taken in one transaction, so that a merged
  run does not stand beside its feature under Ready. The runner saves the merge before it reads the
  features again, so the reading leaves out of Ready what merged after the read of the list began.
- **`settleCommand` instead of `withdrawCommand` for the page.** It can be asked twice, which a lost reply
  makes necessary, and says in one answer whether the command was taken back, answered or is being worked on.
- **The page counts the age of the list from the server's clock** and adds the time since the reading.
- **One row is open at a time**, so that there is one main action. Start is above the text, which can be long.
- **The text of a feature is shown without its header**, with headings, lists, bold and code. Other Markdown
  stays as written. No HTML is made from it.

## Access

New server functions: `getProjectId`, `startRun`, `refreshFeatures`, `getAnswer`, `settle`. They are behind
`requireDevice` like the others. Those that write are POST.

## Structure references

The canvas's board `Factory-Project`, its right column: groups with a small heading, rows with a hairline
between them, and Runs last. Left out: the road to go-live, several projects, and "Arm next milestone".
Different: the runs have a tag instead of an icon, as the stuck run on Waiting has. Archetype: the
contract's "grouped list with one action per row". Mobbin, for structure:

- A row that opens in place between its neighbours:
  [Shangri-La Circle](https://mobbin.com/screens/08a2bb0b-62ff-4136-8ea1-aee00e22f71b). Taken: title and
  arrow in the row, the text below it. Rejected: its one button at the bottom of the screen, which does not
  say which row it is for.
- A panel at the side with the details:
  [Airtable](https://mobbin.com/flows/fc151ae7-c163-4100-9732-07c000ba906c). Rejected: the contract has no
  overlays, and a phone has no side.

## Where each criterion is checked

In `e2e/project.spec.ts`, unless another file is named.

| Criterion | Test |
|---|---|
| Start lands on the run, Back returns | "Start lands on the run, and Back returns to Project" |
| a refresh that changes the lists | "a refresh that changes the lists shows without a reload", and "after a Start …, a feature that merges leaves Ready" |
| what the lists say after a refused start | "after a Start refused because …, a new list decides alone", "a feature that was refused as not ready leaves Ready once a list has it as done", "a feature that was refused as done keeps its row until that is closed", "a feature that the project does not have any more keeps its row, until a list has it as done" |
| the answer says whether it was about the feature | `src/runner/loop/restart.test.ts`, "a refused start says whether the refusal was about the feature" |
| the focus goes while the owner is in another tab | "what had the focus goes while the owner is in another tab, and the focus is there again" |
| a refresh that fails, and works again | "a refresh that fails shows the age of the list, until one works again" |
| what becomes of a run | "what becomes of a run changes Runs and Start without a reload" |
| leaving while a run starts | "leaving the page while a run starts does not bring the owner to it", "a run that starts while … still leads to another screen does not bring the owner to it", "a run that starts while the Project link is followed does not hold its feature under Ready" |
| Start twice | "pressing Start twice quickly creates one run" |
| a run is open | "with a run open there is no Start, and the link opens that run" |
| the runner is off, or claimed the command just before | "with the runner off, Start gives up after 15 seconds, and nothing starts later", "a runner that claimed the command just before is waited for", "an answer is heard while a withdrawal hangs" |
| a refused start | "a refused start shows the reason beside the button, and the row stays open" |
| nothing ready, a failed list | "nothing ready, no list, no project and a wrong address each say so" |
| ready, loading, empty and failed | `e2e/surface-contract.spec.ts`, "/projects/$id" and "/projects" |
