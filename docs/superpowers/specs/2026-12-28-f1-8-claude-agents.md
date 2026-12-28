# F1.8 — Dawnshift starts, follows and resumes a Claude agent (spec)

The item file `roadmap/F1.8.md` is the spec; this note adds what it leaves open.

## Claude's docs that this follows

Read on 2026-12-28:

- [TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript): the options, the
  shapes of the messages, and `spawnClaudeCodeProcess`.
- [Work with sessions](https://code.claude.com/docs/en/agent-sdk/sessions): the id is on the first
  message, and a session can be resumed after an error or a limit.
- [Defer a tool call for later](https://code.claude.com/docs/en/hooks#defer-a-tool-call-for-later):
  the round trip of a question, which is resumed with no new prompt.
- [Hooks in the SDK](https://code.claude.com/docs/en/agent-sdk/hooks) and
  [Handle approvals and user input](https://code.claude.com/docs/en/agent-sdk/user-input): the
  decision of a hook, `canUseTool`, and the form of questions and answers.
- [Configure permissions](https://code.claude.com/docs/en/agent-sdk/permissions): `bypassPermissions`
  and `dontAsk`.
- [What settingSources does not control](https://code.claude.com/docs/en/agent-sdk/claude-code-features#what-settingsources-does-not-control):
  memory and MCP connectors are switched off separately.
- [Modifying system prompts](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts): a
  resumed session keeps the rules it began with, unless `snapshot` is false.
- [Handle the result](https://code.claude.com/docs/en/agent-sdk/agent-loop#handle-the-result) and
  [Usage limits](https://code.claude.com/docs/en/errors#usage-limits): a limit arrives as an error in
  a result marked `success`.
- [Structured outputs](https://code.claude.com/docs/en/agent-sdk/structured-outputs): the schema has
  to be of JSON Schema draft 7.

## Parts

| File | Does |
|---|---|
| `src/runner/agents/runner.ts` | the types, `follow`, and `ClaudeRunner` |
| `src/runner/agents/ask-hook.ts` | puts a question off, answers it, refuses two at once |
| `src/runner/agents/fake.ts` | `FakeRunner`, which plays scripts |
| `scripts/agent-smoke.ts` | a real agent on a scratch project, by hand |

One call of `run`:

1. Read `CLAUDE.md` from the default branch, fetched now. A link in the project is followed.
2. `checkContainer`, then start. This order holds for each container that is started, so also when a
   second one follows because the session was gone.
3. Pass on the session's id with the first message.
4. After the result, let Claude Code end by itself, so that it writes its session down.
5. Give the ending once the process and the container are gone. A `docker` that had to be killed leaves
   its container, which is then removed first.

## How a session goes on

| Resumed with | Claude Code is told |
|---|---|
| an answer to the call that waits | nothing; the hook lets that call through with the answer |
| an answer that the session has already | the question and the answer, and then `message`, or to go on |
| `message` | the message |
| neither | to go on |
| anything, when the session is gone | in a new session: `prompt`, then the answer and `message` |

## Where each criterion is checked

| Criterion | Test |
|---|---|
| endings, the check, killed, session gone, options, `CLAUDE.md`, questions, the login | `src/runner/agents/runner.test.ts`, with scripted messages |
| planted hooks and settings, a question, killed, session gone, the plan's limit, a stop, also of an agent that ignores it, a reviewer | `src/runner/agents/docker.test.ts`, with the real Claude Code and a stand-in for Claude's servers |
| the fake keeps to what a real agent does | `src/runner/agents/fake.test.ts` |
| the real plan, by hand | `scripts/agent-smoke.ts` |
