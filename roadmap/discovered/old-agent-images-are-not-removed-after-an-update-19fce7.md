---
title: Old agent images are not removed after an update
kind: direction
discovered_from: F1.22
discovered_by: feat/f1-22-update
milestone_hint: 
created: 2026-12-29T14:29:01.738Z
---

An update builds an agent image with a new tag when the Dockerfile, the gate or the probe has changed, and nothing removes the images of earlier versions, so they take up disk space until the owner removes them. Done looks like: after an update that works, the images named dawnshift-agent that neither the running version nor the one before it uses are gone.
