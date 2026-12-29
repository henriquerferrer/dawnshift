---
title: An alert address that the browser replaces by itself is not saved, so the device gets no alerts until its owner opens the panel
kind: direction
discovered_from: F1.16
discovered_by: feat/f1-16-alerts
milestone_hint: 
created: 2026-12-29T10:28:24.458Z
---

A browser can replace a push subscription without the page (the event pushsubscriptionchange in the service worker). Dawnshift does not listen for it. The push service then answers 410 for the old address, the runner removes the subscription, and the device gets no alerts until its owner opens the Project screen, sees that they are off and turns them on again. Done looks like: the service worker saves the new address by itself, or the owner is told on another screen that a device lost its alerts.
