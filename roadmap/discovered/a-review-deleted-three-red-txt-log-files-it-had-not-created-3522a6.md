---
title: A review deleted three red-*.txt log files it had not created
kind: gap
discovered_from: F1.2
discovered_by: feat/f1-2-factory-look
milestone_hint: 
created: 2026-12-27T18:20:59.622Z
---

/private/tmp/claude-501/s/900730196703/scratchpad: Not a code problem: a side effect of this review that the owner should know about. While removing my own scratch copies I used the pattern `red-*`, which also deleted three log files I had not created: red-e2e.txt, red-nitro.txt and red-unit.txt (dated Dec 27, 10:36 to 10:43). They cannot be recovered. From their names they look like saved RED test output from earlier work. If a report or PR still needs that output, it has to be produced again. The worktree was not affected: it is clean at b800606 and node_modules is intact.
