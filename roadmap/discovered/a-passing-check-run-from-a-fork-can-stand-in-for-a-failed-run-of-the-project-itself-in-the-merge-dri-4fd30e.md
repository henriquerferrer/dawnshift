---
title: A passing check run from a fork can stand in for a failed run of the project itself in the merge driver
kind: gap
discovered_from: F1.13
discovered_by: feat/f1-13-publish-and-merge
milestone_hint: 
created: 2026-12-29T05:38:15.099Z
---

vendor/sweap/hooks/sweap-merge.sh:892-910 (note in roadmap/discovered/the-merge-driver-counts-checks-that-ran-for-a-fork-s-pull-request-with-the-same-commit-054bb5.md): The discovered note covers only a run from a fork that fails or waits for approval. The same filter also lets a newer green run from a pull request of a fork with the same commit stand in for the failed run of that workflow that belongs to the project itself, because only the newest run of each path counts. The evaluation would then say green for a commit whose own check is red, unless the pre-merge gate catches it. The note should name that direction too, since it is the one that can let something merge.
