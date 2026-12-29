---
title: A clone that makes git wait, or that is no folder any more, ends each try with an error
kind: gap
discovered_from: F1.12
discovered_by: feat/f1-12-review-loop
milestone_hint: 
created: 2026-12-29T01:16:40.784Z
---

sendIn in src/runner/workspace/commits.ts now survives a clone that git cannot read, and the agent is told what git says. Two states are left. When an agent leaves a pipe in the place of .git/config, git waits for it until the limit of five minutes, tried by hand with git status, so sendIn fails. When it puts a file or a link in the place of build/repo, createWorkspace in src/runner/workspace/folders.ts refuses that before git runs. Both end in a plain error, so after three tries the run is stuck with it, and the agent is not told. Done: the agent is told once, or the run is stuck at once with a reason that names the clone, and a slow computer is not blamed on the agent.
