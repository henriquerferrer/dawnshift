---
title: The merge driver counts checks that ran for a fork's pull request with the same commit
kind: gap
discovered_from: F1.13
discovered_by: feat/f1-13-publish-and-merge
milestone_hint: 
created: 2026-12-29T04:10:32.601Z
---

GitHub lists a workflow run by its commit, and anyone can open a pull request from a fork that has the run's exact commit. sweap-merge.sh takes such a run for one of the pull request it watches, because GitHub gives an empty pull_requests list for runs from a fork, and its filter lets an empty list pass. The newest run of each workflow counts, so a run from a fork that fails or waits for approval can make a Dawnshift run stuck although its own checks passed. Dawnshift (F1.13) does not read the logs of such a run, but the driver's word stays. Done: the driver, or tick in src/runner/merge/driver.ts, leaves out runs whose head_repository is not the project's own, with a test for a failed one from a fork beside a green one of the run's own.

The same goes for a pull request that a stranger opens from the run's own branch into another branch of the project. Its checks run on the same commit, its head_repository is the project's own, and GitHub names pull requests by commit and branch, so neither tells the two apart. From reading the driver, not reproduced: a newer run of that pull request that passes could stand in for a failed one of the run's own.
