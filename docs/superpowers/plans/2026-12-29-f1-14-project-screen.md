# F1.14 — the Project screen (plan)

- [x] Read the board and look for references
- [x] Tests for the reading of the project, for taking a command back, and for the text of a feature; see them fail
- [x] Browser tests for each criterion, with a real runner whose stages only wait; see them fail
- [x] `src/core/project.ts` and `settleCommand`, with the server functions on top
- [x] `useCommand`, the screen, `/projects` and the link in the navigation
- [x] Look at the screen on a phone and a computer, with a long feature and with failures, and fix what is off
- [x] Run the specs of the other screens, the shell and the contract, which this touches
- [x] Break the rules once and see their tests fail

## After the second review

- [x] Bring `main` in
- [x] Tests for what the lists say after each kind of refusal, for the kind in the answer, and for the focus with another tab in front; see them fail
- [x] The kind of a refusal in `CommandAnswer`, what is done in the reading, and the rule on the screen
- [x] `src/app/focus.ts`: a blur of the whole tab or window
