---
title: A bad projects.json entry makes the refresh throw without saving a reason
kind: gap
discovered_from: F1.14
discovered_by: chore/f1-14-blocked
milestone_hint: 
created: 2026-12-29T06:57:29.948Z
---

src/runner/projects/refresh.ts:17: `readProject(dir)` is called outside the `try`, so a bad entry in projects.json (for example a wrong `checkout` or `repo`) makes the refresh throw without saving a reason. If a list was read before, the Project screen keeps showing it with no age and no Check again, although the runner can no longer refresh it.
