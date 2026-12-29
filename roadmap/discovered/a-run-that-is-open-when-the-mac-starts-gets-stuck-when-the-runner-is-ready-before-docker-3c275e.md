---
title: A run that is open when the Mac starts gets stuck when the runner is ready before Docker
kind: gap
discovered_from: F1.17
discovered_by: feat/f1-17-mac-mini-service
milestone_hint: 
created: 2026-12-29T11:49:09.877Z
---

After a restart of the Mac, launchd starts the runner at login, and Docker Desktop may take longer to be ready. The runner goes on with the open run at once, checkContainer finds that Docker is not running, and the run becomes stuck, so the owner has to press Retry. Found by reading the code, not tried. Done when a run that is open at login waits for Docker for a few minutes before it becomes stuck.
