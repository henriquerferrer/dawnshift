# Copied from sweap

These files are copied unchanged from [sweap](https://github.com/henriquerferrer/sweap), by the
same owner, under the MIT licence in [LICENSE](LICENSE).

| Here | In sweap |
|---|---|
| `hooks/` | `plugin/hooks/`, the whole folder |
| `tools/sweap-note.mjs` | `plugin/tools/sweap-note.mjs` |
| `tools/sweap-board.lib.mjs` | `plugin/tools/sweap-board.lib.mjs` |
| `tools/sweap-product-check.mjs` | `plugin/tools/sweap-product-check.mjs` |
| `tools/sweap-board.overview.mjs` | `plugin/tools/sweap-board.overview.mjs` |
| `tools/sweap-setup.mjs` | `plugin/tools/sweap-setup.mjs` |
| `bin/` | `plugin/bin/`, the whole folder |
| `templates/` | `plugin/templates/`, the whole folder |
| `workflows/run.js` | `plugin/workflows/run.js` |
| `playbook/agentic-loop-playbook.md` | `plugin/playbook/agentic-loop-playbook.md` |

The last five are here because sweap's own tests of the scripts in `hooks/` need them. Some of the
commands in `bin/` start files that are not copied, and do not work here.

Source commit: `b986049afbfa5675eadf49810f902f151d4a666b` (sweap 0.62.0)

To update, copy the files again from a newer commit and change the commit above. Do not edit them
here.

A file named `.sweap-merge-test-seams` in `hooks/` would let the environment change the merge driver.
It belongs in the copies that tests make, and not here.

## Rewritten for Dawnshift's agents

The prompts in `src/runner/stages/prompts/` are not copies. They were rewritten from these texts of the
same commit, for agents that work alone in a container, without a GitHub login and without sweap's
commands. When one of the sources changes, read what is new and carry over by hand what fits.

| Prompt | From, in sweap |
|---|---|
| `builder.md` | the worker brief in `plugin/playbook/agentic-loop-playbook.md` (between `worker-brief:begin` and `worker-brief:end`), and `implementPrompt`'s rules in `plugin/workflows/run.js` |
| `reviewer.md` | `plugin/agents/reviewer.md`; what `ui` and `migration` ask for is from "Review dimensions" in the playbook |
| `security-reviewer.md` | `plugin/agents/security-reviewer.md`, without the skill that it runs, and with the way of looking written out |
| `fixer.md` | `reviewFixPrompt` and `fixPrompt` in `plugin/workflows/run.js`, and the worker brief |

Written for Dawnshift: how to ask the owner, `nothing_to_fix`, the rule about weaker checks beyond
tests, and the marking of the project's text. The result schemas in
`src/runner/stages/render.ts` began as `REVIEW` and `REVIEW_FIX` in `plugin/workflows/run.js`.
