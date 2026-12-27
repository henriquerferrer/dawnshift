# F1 — one feature, start to finish (design)

Decided with Henrique on 2026-12-26. Items in `roadmap/F1.*.md` build this; when
an item and this note disagree, the item wins and the note gets corrected.

## What F1 is

Dawnshift is sweap reimagined: it runs the loop itself. At the end of F1 you open
it on your phone, pick a feature that is already written up in Caduceus, and
start it. It builds, reviews, asks you when it needs a decision, carries on when
you tap an answer, and merges when the checks pass.

**It worked if** one real Caduceus feature went from Start to merged with a phone
as the only thing the owner touched.

## Decisions

| Decision | Choice |
|---|---|
| Users | One owner. No sign-up, no roles. |
| First project | Caduceus (public repo, Go). |
| Engine | Dawnshift's own loop; sweap's tested parts are copied in (MIT, same owner). |
| Interruptions | A product question, a stuck run, and one alert when it finishes. Nothing else. |
| Merging | Automatic, after an independent review and every check. |
| Stop after a pull request exists | Close it with a short note and keep its branch on GitHub. A new Start begins fresh. |
| A check fails and the fixer finds nothing wrong | Dawnshift reruns it once by itself. A second failure is `stuck`. |
| Claude plan | No limit in F1. A run waits for the reset and carries on. |
| Screens | Waiting, Run, Project, Pair. The look is the "Factory" page of the owner's canvas (claude.ai/artifact/AU6jsg7HEhu8NRxkkSzsaE). |
| Host | The Mac mini, reached through `tailscale serve`. |
| Agents | Each stage runs in its own Docker container. |

**Not in F1:** several projects or the Floor (F2); planning or writing features
from the phone (F3); audits, product checks and reports (F4); more than one run
at a time; a separate `ui` or `migration` review for features with those tags; holding back part of
the Claude plan for the owner; a native app; dark mode; anyone but the owner.

## Stack

TypeScript on Node 24, one package, two programs that share one SQLite file:

| Program | Built with | Does | Writes |
|---|---|---|---|
| **App** | TanStack Start (React, Vite, Nitro for Node), TanStack Query, Tailwind v4 | Screens, pairing, taking answers | devices, pairing codes and wrong tries, commands, answers, push subscriptions, and the `changes` rows for these |
| **Runner** | Plain Node, `@anthropic-ai/claude-agent-sdk` | Agents, git, GitHub, merging, alerts | everything else, with its `changes` rows; it also removes push subscriptions that no longer work |

The `dawnshift` command writes only what the app may write: pairing codes,
removed devices with their alert subscriptions, and commands.

- `src/core/`: what both use (the zod contract, the database, the clock).
- `src/routes/`, `src/app/`, `src/start.ts`: the app. It never imports `src/runner/`, and never runs git or `gh`.
- `src/runner/`: the runner. `src/cli/`: the `dawnshift` command.

A run lasts hours and must survive restarts, so it does not live in a web server:
restarting the app never interrupts a run. Biome, Vitest, Playwright with axe.
pnpm and `just`. The runner and the command line run from source with Node 24's
own TypeScript support; only the app is built. Versions of `@tanstack/*` and `nitro` are pinned exactly; the
Start docs call the Nitro plugin "still under active development".

Before writing app code, read the current Start docs (tanstack.com/start/latest):
server functions, server routes, middleware, import protection, hosting.

## Vocabulary shared by the items

A **run** takes one feature through the loop. It has a `stage` and a `status`:

- `stage`: `build` · `review` · `fix` · `publish` · `checks` · `merge`
- `status`: `running` · `waiting_answer` · `waiting_usage` · `stuck` · `stopped` · `merged`

`stopped` and `merged` are final, with one exception: a stopped run whose pull
request turns out to have merged becomes `merged`. A run in any other status is *open*, and at
most one run is open at a time.

Every step a run can take. F1.6 builds exactly this table, and a pair that is not
in it throws:

| Stage | Outcome | Next |
|---|---|---|
| `build` | `done` | `review` |
| `review` | `done` | `publish` |
| `review` | `findings` | `fix` |
| `fix` | `done` | `review` |
| `fix` | `nothing_to_fix` (only after a failed check) | `checks`, after one rerun |
| `build`, `fix` | `asked` | same stage, `waiting_answer` |
| `publish` | `done` | `checks` |
| `publish` | `findings` (the base branch conflicts) | `fix` |
| `checks`, `merge` | `findings` (a check failed because of the code) | `fix` |
| `checks`, `merge` | `behind` | `publish`, which merges the base branch in first |
| `checks`, `merge` | `merging` | `merge` |
| `checks`, `merge` | `merged` | status `merged` |
| `build`, `review`, `fix` | `usage_limit` | same stage, `waiting_usage` |
| any | `failed` (worth trying again) | same stage after 1 and 5 minutes, then `stuck` |
| any | `stuck` (trying again will not help) | status `stuck` at once |

A run gets five `fix` stages, then `stuck`; Retry repeats the stage it stopped in
and allows five more. Stop works in every open status.

## Principles, and where they come from

- The saved row is the truth; a process is disposable. Work starts at once, and
  any restart carries on from the row (Rakazo's run dispatch).
- Signals carry no content. The app says "run 3 changed" and the page reads it
  again (Rakazo).
- Only the runner changes a run. The app asks, by saving a command.
- One isolated folder per feature, and paths are checked before an agent starts
  (Symphony, spec section 9.5). It is a separate clone, not a worktree, and only
  plain commits come back out of it. A reviewer gets a new clone of its own.
- Agents run in a container, with the whole Claude Code process inside. Claude's
  docs say the built-in shell sandbox "isn't a security boundary" and is not enough
  for unattended runs. What an agent must not reach is not there: the owner's home,
  the keychain, other projects, the Mac's ports, and every address not allowed.
- Agents hold no login at all. Dawnshift pushes and merges, and a go-between outside
  the container adds the Claude login to their requests.
- A question never holds a process open: the session is saved, the process
  exits, and the answer resumes it (Claude Agent SDK, `defer`).

## Assumptions to check while building

- The owner's Claude plan works for Agent SDK runs. Tried on 2026-12-27 with Claude
  Code itself (`claude -p`), not yet with the SDK: a made-up login, with
  `ANTHROPIC_BASE_URL` pointing at a small go-between that swapped in the real
  `claude setup-token` token, got an answer. The same made-up login sent straight to
  Claude got 401. F1.8 tries the SDK first.
- What an agent tricked by hostile text could still do: use up the plan until the
  run is stopped, and send out what is in its container through an allowed site.
  That is Caduceus's code, which is public, and the run's own files. No login is in
  there, so none can leak.
- Docker runs on the Mac mini. Tried on 2026-12-27 with Docker Desktop 4.54.0 (Engine 29.1.2) on a
  Mac: a container on an internal network, read-only, without capabilities, could not
  see `/Users`, a port on the Mac, or the internet; an ordinary one reached the port.
- `defer` needs `@anthropic-ai/claude-agent-sdk` 0.3.339 or newer. Read the current SDK
  docs before F1.8, F1.9 and F1.25; do not build them from memory.
