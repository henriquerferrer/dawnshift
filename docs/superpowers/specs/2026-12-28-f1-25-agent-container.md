# F1.25 — agents run in a container (spec)

The item file `roadmap/F1.25.md` is the spec; this note adds what it leaves open.

## Claude's docs that this follows

Read on 2026-12-28:

- [Choose a sandbox environment](https://code.claude.com/docs/en/sandbox-environments): with
  permission prompts off, the isolation is what protects the computer, and the whole Claude Code
  process belongs inside it, not as root.
- [Securely deploying AI agents](https://code.claude.com/docs/en/agent-sdk/secure-deployment): the
  options of a hardened container, and a proxy outside it that adds the login. It also warns that a
  proxy that goes by the name in `CONNECT` can be led to another host.
- [LLM gateway protocol](https://code.claude.com/docs/en/llm-gateway-protocol): the headers that a
  gateway has to pass on.
- [Tool reference](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-reference) and
  [Mid-conversation tool changes](https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages):
  which tools run on Claude's servers, and the two places that define tools.

## Parts

```
runner ── docker run ──> agent ── internal network ──> gate ── ordinary network ──> internet
                         /work/build or /work/review-<n>     the login, read-only
                         /work/in (read-only), /work/out
```

| File | Does |
|---|---|
| `agents/Dockerfile` | the one image, for agents and gate |
| `src/runner/container/docker.ts` | runs `docker`; builds the image, tagged by a hash of what is copied into it and the Dockerfile |
| `src/runner/container/container.ts` | arguments, starting, networks, removal |
| `src/runner/container/gate.ts` | runs in the gate's container |
| `src/runner/container/probe.ts` | runs in the agent's container, for the check |
| `src/runner/container/check.ts` | says what should be, and starts the probe |

- Names and labels carry a number of the runner's process. What has the label of the data folder and
  another number is a leftover. It goes when the runner starts, and before a gate opens.
- The gate listens on its address in the run's own network, not on the other one.
- The gate passes on: `accept`, `accept-encoding`, `user-agent`, `x-app`, `anthropic-*`,
  `x-stainless-*`, `x-claude-*`. From the answer it keeps back cookies and what is about the connection.
- `allowedHosts` takes whole host names, without wildcards. The gate connects to port 443, over IPv4,
  at the address that it looked at.
- In the check, a refused connection counts as reached: something there answered.

## What stays possible

- An agent can send what is in its container to an allowed host, as the design note says.
- Inside an encrypted connection to an allowed host, the gate does not see which site is asked for.

## Where each criterion is checked

| Criterion | Test |
|---|---|
| arguments, a full environment, Docker not running | `src/runner/container/container.test.ts` |
| hosts, addresses, requests, the line end | `src/runner/container/gate.test.ts` |
| hosts in `projects.json` | `src/runner/projects/project.test.ts` |
| out of reach, folders, the check, the login, a killed runner | `src/runner/container/docker.test.ts`, with real Docker |
| `start` is refused; a failed check makes a run stuck | `src/runner/loop/restart.test.ts`, `src/runner/loop/engine.test.ts` |
