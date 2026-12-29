---
title: A browser test of an alert in the service worker can fail on a busy Mac
kind: gap
discovered_from: F1.24
discovered_by: feat/f1-24-demo
milestone_hint: 
created: 2026-12-29T16:21:30.166Z
---

e2e/alerts.spec.ts, 'the service worker shows an alert, and a tap opens its address', failed once: 5 seconds after the alert was delivered none was shown. That was with four spec files at once. By itself it passed three times on the F1.24 branch and three times on main. The cause is not known. Done looks like: it passes beside the other specs on a busy machine.
