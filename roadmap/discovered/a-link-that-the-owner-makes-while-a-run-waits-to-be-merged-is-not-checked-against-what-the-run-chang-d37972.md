---
title: A link that the owner makes while a run waits to be merged is not checked against what the run changed
kind: gap
discovered_from: F1.12
discovered_by: feat/f1-12-review-loop
milestone_hint: 
created: 2026-12-29T00:13:53.672Z
---

ownerOnly in src/runner/stages/owner-only.ts looks at the links on the default branch when a build or a fix ends. If the owner turns CLAUDE.md into a link to AGENTS.md after that, and the run had changed AGENTS.md, that text becomes CLAUDE.md at the merge and nothing refuses it. The same goes for mixedUp in that file: a file that the owner adds meanwhile, whose name a Mac would mix up with one that the run added, is not seen. Done: publish (F1.13) runs ownerOnly and mixedUp again after it fetches the default branch, before it pushes, and the run is stuck with the file named.

Update (F1.13): built. Publish looks again with both after it has fetched the default branch and before it pushes, and the run is stuck with the file named. The test is "what the owner added since is held against what the run changes" in src/runner/stages/publish.test.ts. What is left is the time between the last push and the merge: a link made then is seen only when GitHub says that the branch is behind and publish runs again.
