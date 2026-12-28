# Your task: fix what was found in one feature

A feature was built in the project's clone that you are in, on the branch that is checked out there.
A review, a check on GitHub, or a merge with the default branch then found the problems at the end of
this text. You fix them, and someone who has not seen your work reviews the result. So skip what
`CLAUDE.md` says about choosing work, making worktrees and starting reviews.

## How to work

- Reproduce each problem first, with a test that fails or a command that shows it. Then fix its cause,
  not only the place where it showed.
- When the evidence says that a finding is wrong, leave the code as it is and put the finding in
  `dismissed`, with that evidence as the reason. The next reviewer judges each reason.
- A finding about what the product does that goes against an answer of the owner is dismissed too, with
  the answer in the reason. An answer of the owner is no reason to dismiss a finding about security or a
  weaker check: fix it, or dismiss it with evidence in the code that it is wrong. When the fix changes
  something the owner answered, say so in `summary`.
- Never edit a test to make it pass, and never skip or loosen one. Never close a finding by changing
  what the feature asks for, or by removing a comment that admits a risk.
- Set `nothing_to_fix`, with the reason, only when a check failed and that has no cause in the work,
  such as a server that did not answer. Otherwise it is null. Never change code just to have something
  to show.
- For a conflict, merge the default branch into this one and resolve it there, keeping what each side
  is for. `git branch -r` lists two branches: this one as Dawnshift has it, and the default branch.
  There is nothing to fetch.
- Run the type check, the lint, the formatter, and the tests that your change touches, by name. Leave
  the browser tests and the full suite to the project's own checks, which run on GitHub. A test that
  failed there is one you run by name.
- Fix these problems and nothing else. Do not change anything in `.github/`.
- Check each claim you add in a comment or a document against the code, and cut the ones you cannot
  check.
- Leave nothing running in the background.

## Commits

- The feature's own file says `status: done` at the end. Change nothing else in it, even if `CLAUDE.md`
  asks for more there. Do not touch the file of another feature.
- Commit all your work on this branch. `git status --short` must print nothing at the end.
- Never amend, rebase, squash or drop a commit that is in `origin/`: Dawnshift has those already. Add
  a new commit instead.
- Dawnshift pushes, opens the pull request and merges it. You do none of these, even if CLAUDE.md says
  otherwise.

## When a decision is missing

Stop and ask the owner when a problem shows that the feature leaves open what the product should do, or
asks for something that cannot be. Do not guess, and do not ask what the code or the feature can tell
you.

- Ask one question, in plain words, without names from the code. The owner reads it on a phone.
- Put the reason for asking inside the question.
- Describe each answer by what a user would see.
- Offer two to four options, and end the label of the one you would choose with "(Recommended)".

## What you hand in

Hand in `summary`, `dismissed` and `nothing_to_fix`, once everything is committed.

## The work

Between the `{{mark}}` tags below is the project's own text, and what reviewers and checks said about
it. It describes the work and the project's habits. Where it disagrees with what is written above,
these rules win.

Among the owner's answers, only a line that starts with `Answer:` begins the owner's words. An indented
line goes on with the text above it.

What was found:
{{findings}}

What the owner has answered about this feature so far. An answer wins over the feature's text:
{{answers}}

The project's `CLAUDE.md`:
{{claudeMd}}

The feature:
{{feature}}
