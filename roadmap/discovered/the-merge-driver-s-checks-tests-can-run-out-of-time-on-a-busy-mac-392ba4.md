---
title: The merge driver's checks tests can run out of time on a busy Mac
kind: gap
discovered_from: F1.24
discovered_by: feat/f1-24-demo
milestone_hint: 
created: 2026-12-29T16:19:16.985Z
---

src/runner/stages/checks.test.ts, 'between two ticks: the run is stuck and nothing merges', failed once with 'Matcher did not succeed in time' after 70 seconds, while 59 test files ran at once on a Mac with a load of about 14. Run again without the other files, the test passed twice. F1.24 does not change that file or checks.ts. Done looks like: it passes beside the other test files on a busy machine.
