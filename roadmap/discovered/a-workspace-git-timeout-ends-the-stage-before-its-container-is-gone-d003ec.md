---
title: A workspace git timeout ends the stage before its container is gone
kind: gap
discovered_from: F1.8
discovered_by: feat/f1-8-claude-agents
milestone_hint: 
created: 2026-12-28T20:05:57.982Z
---

src/runner/workspace/commits.ts:227: This is the same defect as round 1s second finding, in sibling code. When git in the workspace passes its time limit, the timer calls `child.kill()` and rejects at once, without waiting for the container to go. If the program in the container ignores the signal, it can keep writing to the folders of the run for about 10 more seconds while the stage has already ended. `said` in src/runner/container/check.ts:98 does the same with SIGKILL, which leaves the container until the removal that follows. `Contained.gone`, new in this diff, would let both wait.
