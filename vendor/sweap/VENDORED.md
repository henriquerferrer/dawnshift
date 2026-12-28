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
