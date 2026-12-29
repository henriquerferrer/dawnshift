---
title: Retry on a screen state moves the focus to the h1 and can jump a long page to the top
kind: gap
discovered_from: F1.15
discovered_by: chore/f1-15-blocked
milestone_hint: 
created: 2026-12-29T08:00:06.658Z
---

src/app/components/screen-states.tsx:23: Retry moves the focus to the h1 without preventScroll. The shell Retry is sticky, so it can be pressed far down a long page, and the page then jumps to the top. Measured on a Run screen with 25 events: scrollY went from 1093 to 0 on pressing "Retry reading what waits for you". The focus() call is on the base branch already. This is the same kind of jump that focus.ts was just fixed for, and it could go with the discovered item about the shell Retry.
