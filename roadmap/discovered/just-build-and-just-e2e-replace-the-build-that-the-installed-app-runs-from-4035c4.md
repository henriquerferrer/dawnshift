---
title: just build and just e2e replace the build that the installed app runs from
kind: gap
discovered_from: F1.24
discovered_by: feat/f1-24-demo
milestone_hint: 
created: 2026-12-29T16:49:23.264Z
---

justfile:44: `just build` and `just e2e` have the same effect when they are run in the clone that the installed services run from: they replace `.output` under the running real app without restarting it. Neither promises to touch nothing real, so this is only a note.
