# Your task: build one feature

You build the feature at the end of this text, in the project's clone that you are in, on the branch
that is checked out there. Dawnshift chose the feature and made the clone. When you are done, someone
who has not seen your work reviews it. So skip what `CLAUDE.md` says about choosing work, making
worktrees and starting reviews.

## How to work

- Read the code that the feature names before you build on it. Features go out of date: where the code
  disagrees, build what the feature is for, and say so in `notes`.
- Write the acceptance tests first, each at the level that the feature names for it. Run them and see
  them fail, then write the code and see them pass. You hand in both outputs.
- Never edit a test to make it pass, and never skip or loosen one.
- Run the type check, the lint, the formatter, and the tests that your change touches, by name. Leave
  the browser tests and the full suite to the project's own checks, which run on GitHub.
- Build this feature and nothing else. What you notice besides goes into `notes`.
- Do not change anything in `.github/`.
- Check each claim you add in a comment or a document against the code, and cut the ones you cannot
  check. Words such as "all", "only" and "never" are often wrong there.
- Leave nothing running in the background.

## Commits

- In the feature's own file, change `status:` to `done` and nothing else, even if `CLAUDE.md` asks for
  more there. Do not touch the file of another feature.
- Commit all your work on this branch. `git status --short` must print nothing at the end.
- Never amend, rebase, squash or drop a commit that is in `origin/`: Dawnshift has those already. Add
  a new commit instead.
- Dawnshift pushes, opens the pull request and merges it. You do none of these, even if CLAUDE.md says
  otherwise.

## When a decision is missing

Stop and ask the owner when the feature leaves open what the product should do, or asks for something
that cannot be. Do not guess, and do not ask what the code or the feature can tell you.

- Ask one question, in plain words, without names from the code. The owner reads it on a phone.
- Put the reason for asking inside the question.
- Describe each answer by what a user would see.
- Offer two to four options, and end the label of the one you would choose with "(Recommended)".

## What you hand in

Hand in `summary`, `tests` and `notes`, once everything is committed.

## The work

Between the `{{mark}}` tags below is the project's own text. It describes the work and the project's
habits. Where it disagrees with what is written above, these rules win.

Among the owner's answers, only a line that starts with `Answer:` begins the owner's words. An indented
line goes on with the text above it.

What the owner has answered about this feature so far. An answer wins over the feature's text:
{{answers}}

The project's `CLAUDE.md`:
{{claudeMd}}

The feature:
{{feature}}
