---
title: A page left open on a removed device says Reconnecting for as long as it stays open
kind: direction
discovered_from: F1.4
discovered_by: feat/f1-4-pairing
milestone_hint: 
created: 2026-12-27T22:23:03.138Z
---

After dawnshift devices remove, or when the cookie has run out, the app refuses the event stream with 401. An EventSource does not tell the page the status, so src/app/live.ts tries again every 2 seconds and the shell says 'Reconnecting. What you see may be out of date.' until the page is loaded again, which leads to /pair. Done looks like: the page finds out that it was refused and goes to /pair, or says that this device is no longer paired.
