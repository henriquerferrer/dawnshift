---
title: The restart test can fail while it removes its folder, on a busy Mac
kind: gap
discovered_from: PR #21
discovered_by: feat/f1-25-agent-container
milestone_hint: 
created: 2026-12-28T18:55:18.201Z
---

On 2026-12-28, at a load above 20 and beside other tests, 'Dawnshift's own runner takes the commands, and says that it cannot build yet' in src/runner/loop/restart.test.ts failed once with ENOTEMPTY in Fixture.remove, after its own checks had passed. Four runs of the file alone passed. The likely cause, not shown: the runner is killed with SIGKILL, and a git that it had started goes on writing in the folder while it is removed. Done when the test's clean-up waits for what the killed runner had started.
