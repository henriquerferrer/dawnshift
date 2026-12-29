---
title: A git error in lastMet is read as no common commit and blamed on the agent
kind: gap
discovered_from: F1.12
discovered_by: chore/f1-12-blocked
milestone_hint: 
created: 2026-12-29T00:24:07.286Z
---

src/runner/workspace/commits.ts:109: `lastMet` ignores the exit status of `git merge-base`, so a git error (status 128) looks the same as "no common commit". `lookAt` in src/runner/stages/work.ts now turns an empty result into a problem for the agent ("It is not clear where the branch left main. Merge origin/main into it"). A fault of this computer would then be blamed on the work of the agent and use up its one chance. Seen by reading only, not reproduced.
