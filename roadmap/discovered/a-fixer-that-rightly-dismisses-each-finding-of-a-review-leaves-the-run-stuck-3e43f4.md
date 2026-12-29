---
title: A fixer that rightly dismisses each finding of a review leaves the run stuck
kind: direction
discovered_from: F1.12
discovered_by: feat/f1-12-review-loop
milestone_hint: 
created: 2026-12-29T00:00:09.366Z
---

F1.12 asks for a new commit from each fix that follows a review, so a fixer that shows each finding to be wrong and changes nothing gets its work back once, and then the run is stuck with its reasons. The fixer's prompt (F1.11) tells it to leave the code alone in that case and says that the next reviewer judges the reason. Retry goes on with the same fixer. To decide: whether such a fix may go to a new review without a commit, which would settle a wrong finding without the owner.
