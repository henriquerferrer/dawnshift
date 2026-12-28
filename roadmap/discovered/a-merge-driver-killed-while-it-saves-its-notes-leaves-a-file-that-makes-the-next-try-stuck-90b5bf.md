---
title: A merge driver killed while it saves its notes leaves a file that makes the next try stuck
kind: gap
discovered_from: F1.21
discovered_by: feat/f1-25-agent-container
milestone_hint: 
created: 2026-12-28T18:55:18.115Z
---

sweap-merge.sh saves its notes through a file named <pr>.json.v<n>, and one that is killed before it moves that file leaves it behind. On a Mac the next tick then says 'version file ... already exists', which Dawnshift turns into a stuck run; tried on 2026-12-28 by putting such a file there. On Linux the next tick ends with 'File: unbound variable' instead: sm_mtime in the script tries 'stat -f %m' first, and GNU stat prints several lines for that before it fails, which the script then uses as a number. The test 'a tick that outlives the runner > does not hold up anyone once it was killed too' in src/runner/merge/driver.test.ts failed that way in GitHub's checks (run 52359629370), and can fail again whenever its kill comes at that moment. The files in vendor/sweap are not to be edited here. Done when sweap reads the time with 'stat -c' first, the fixed script is copied here, and a tick after such a kill answers again, for example because Dawnshift removes the file once no driver is alive.

Update 2026-12-28: this crash turned the default branch red (run 52377067913), so Dawnshift now removes the file once no driver is alive, with a test. What is left is in sweap only: `sm_mtime` should try `stat -c` before `stat -f`. Until then the same crash can still happen on Linux when a driver is killed before its lock has an `info` file, or during a takeover.
