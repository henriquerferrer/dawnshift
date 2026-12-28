---
title: Sweap's own tests of its merge driver fail on a busy Mac when 5 seconds run out
kind: gap
discovered_from: F1.21
discovered_by: feat/f1-21-merge-driver
milestone_hint: 
created: 2026-12-28T16:45:58.665Z
---

In vendor/sweap/hooks/sweap-merge.test.sh, the case 'flake: with a 5 s budget the merge still lands' gives the driver 5 real seconds for a whole merge. On 2026-12-28, at a load of about 70 and with Dawnshift's own tests beside it, the time ran out, and 3 of the 431 checks failed: that one and the two that build on it. So just test can fail on a busy Mac although nothing is wrong. Done when the case does not depend on how fast the computer is, in sweap, and the fixed file is copied here.
