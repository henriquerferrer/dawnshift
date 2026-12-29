---
title: The focus is lost when the shell's Retry goes because a read worked by itself
kind: gap
discovered_from: F1.15
discovered_by: feat/f1-15-run-screen
milestone_hint: 
created: 2026-12-29T07:28:38.540Z
---

In AppShell the notice of a failed read (what waits for you, or whether the runner answers) has a Retry button. When the read works by itself, after a signal or a repeated try, while that button has the focus, the button goes and the focus falls to the body of the page. Reproduced on /waiting: let the reads fail, focus Retry, let them work again, wait; document.activeElement is BODY. It fits a failure of the last line of the test 'when it cannot be read again, it says so and keeps what it showed' in e2e/waiting.spec.ts, seen once in a run of 161 tests and not in 12 repeats of that test alone: the read can work between the focus and the press of Enter. Done: the focus goes to the heading of the page then too (useKeptFocus in src/app/focus.ts does that for a part of a page), with a test, and that test does not fail this way any more.
