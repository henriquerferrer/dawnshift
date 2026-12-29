---
title: A link that the owner makes while a run waits to be merged is not checked against what the run changed
kind: gap
discovered_from: F1.12
discovered_by: feat/f1-12-review-loop
milestone_hint: 
created: 2026-12-29T00:13:53.672Z
---

ownerOnly in src/runner/stages/owner-only.ts looks at the links on the default branch when a build or a fix ends. If the owner turns CLAUDE.md into a link to AGENTS.md after that, and the run had changed AGENTS.md, that text becomes CLAUDE.md at the merge and nothing refuses it. Done: publish (F1.13) runs ownerOnly again after it fetches the default branch, before it pushes, and the run is stuck with the file named.
