---
title: The devices command test comes close to Vitest's 5 second limit on a busy machine
kind: direction
discovered_from: F1.5
discovered_by: feat/f1-5-ready-features
milestone_hint: 
created: 2026-12-28T11:36:31.592Z
---

On 2026-12-28, with a load average around 100, 'devices lists the paired devices, and remove revokes one' in src/cli/main.test.ts took 4.6 seconds. In that hour one test outside src/runner and src/core failed in one of six runs. Its name was not kept, so whether it was this one is not known. Done when the failing test is known, and it does not depend on how busy the machine is.
