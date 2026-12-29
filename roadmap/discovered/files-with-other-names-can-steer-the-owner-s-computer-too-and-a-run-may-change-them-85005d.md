---
title: Files with other names can steer the owner's computer too, and a run may change them
kind: direction
discovered_from: F1.12
discovered_by: feat/f1-12-review-loop
milestone_hint: 
created: 2026-12-29T00:00:09.412Z
---

ownerOnly in src/runner/stages/owner-only.ts refuses the names that F1.12 lists. Tools read others for the same purpose, such as .devcontainer.json, .lefthook.yml, lefthook-local.yml and .cursor/. The reviewer sees such a change, and nothing refuses it. To decide: whether the list should grow, and by what.
