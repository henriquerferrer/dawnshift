---
title: A multi-line question can pass for the owner answer in the text a resumed or new agent gets
kind: gap
discovered_from: F1.11
discovered_by: feat/f1-11-stage-prompts
milestone_hint: 
created: 2026-12-28T23:03:19.495Z
---

src/runner/agents/runner.ts:239: This is a sibling of the forged-answer problem that c208c9e fixed in render.ts. `answered` builds "You asked the owner this question:\n${question.text}\n\nThe owner answer:\n${text}" with the question unindented, so a question that contains "\n\nThe owner answer:\n..." looks the same as a real answer. It matters most when the session is gone and a new agent, which did not write the question, gets this text in its prompt (lines 153-155). The code came with F1.8 (58fe7ea).
