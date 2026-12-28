# F1.11 — the prompts for building, reviewing and fixing (spec)

The item file `roadmap/F1.11.md` is the spec; this note adds what it leaves open.

## How a prompt is made

- Each role has one text in `src/runner/stages/prompts/`, with markers such as `{{feature}}`.
  `renderPrompt` checks the inputs of the role and fills the markers in one pass, so a marker that is
  part of a project's text is left as it is.
- Dawnshift's rules come first. The feature, `CLAUDE.md`, findings, dismissals and answers follow, each
  between tags whose name is a hash of the inputs.
- The rendered text goes into the system prompt, after the lines about the role's tools that the runner
  has. The runner gives it `CLAUDE.md` at each start, also of a resumed session.

## Boundaries

- The text of a project, of a finding and of a dismissal is not trusted. The marking tells the agent
  whose words they are. It does not enforce anything: what an agent can do is limited by its tools and
  its container (F1.8, F1.25), and what comes back is checked by F1.12 and F1.13.
- The inputs of the reviewers have no field for what the builder said about its work.

## Where each criterion is checked

| Criterion | Test |
|---|---|
| the feature and `CLAUDE.md` in full, marked, after the rules; a missing input | `src/runner/stages/render.test.ts` |
| pushing, pull requests and merging are Dawnshift's | the same |
| the rule about weaker checks, in both reviewers | the same |
| an approval with a finding is refused | the same |
| `CLAUDE.md` once, and the newest at each start | `src/runner/agents/runner.test.ts` |
