---
title: Sweap's merge scripts can lose their lease or refuse a good merge with bash 5 on Linux
kind: gap
discovered_from: F1.21
discovered_by: feat/f1-21-merge-driver
milestone_hint: 
created: 2026-12-28T15:12:12.777Z
---

In sweap's sweap-merge.sh and pre-merge-gate.sh a time limit is a subshell that sleeps and is killed when the command ends. With bash 5.2 on Linux, a subshell that is killed right after it began runs the EXIT trap of the script. In the driver that lets go of the lease (lease lost, lock gone), and in the gate it refuses the merge (internal error). On 2026-12-28, on a very busy machine, this happened in 238 of 1500 tries with a command that ends at once, in none of 500 with one that takes 30 ms, and in none of 1500 with bash 3.2 on a Mac. Dawnshift runs on a Mac, so its merges are not known to be affected; a newer bash from Homebrew was not tried, and the driver would use that for the gate. Because of this, test/sweap.test.ts leaves out the suites pre-merge-gate, stop-failure-notify and sweap-merge on Linux, where GitHub's checks run. Done when sweap's traps do nothing in a subshell, the fixed scripts are copied here, and those suites run on Linux too. That stop-failure-notify has the same cause is not shown: it failed once beside other suites and passed alone.
