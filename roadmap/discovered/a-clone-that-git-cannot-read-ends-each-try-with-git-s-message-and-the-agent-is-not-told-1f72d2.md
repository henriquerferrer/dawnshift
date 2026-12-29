---
title: A clone that git cannot read ends each try with git's message, and the agent is not told
kind: gap
discovered_from: F1.12
discovered_by: feat/f1-12-review-loop
milestone_hint: 
created: 2026-12-29T00:52:48.591Z
---

When an agent leaves a .git that git itself cannot read, such as a broken .git/config, a broken .git/index or a ref to a commit that is not there, sendIn or uncommitted in src/runner/workspace/commits.ts fails with a plain error. After three tries the run is stuck with git's message, and the agent never hears that its clone is broken. Tried by hand with the script UPDATE: a bad line in .git/config makes git init fail, and a ref without its commit makes git fetch fail. Done: the agent is told once what git says about its clone, or the run is stuck with a reason that names the clone, and a fault of this computer is not blamed on the agent.
