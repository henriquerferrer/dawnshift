# F1.25 — agents run in a container (plan)

- [x] Read Claude's docs, and try the network, the mounts and Claude Code's requests by hand
- [x] Tests for the arguments, the gate, the check and real containers, and see them fail
- [x] `agents/Dockerfile` and `just agent-image`
- [x] `gate.ts`, `container.ts`, `probe.ts`, `check.ts`
- [x] `allowedHosts` refuses GitHub and Claude
- [x] `Stuck` in the engine; the check before `start`; leftovers removed when the runner starts
- [x] Open the container and the gate once and see their tests fail
- [x] The check for each role, and Caduceus's own checks inside
