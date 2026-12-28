# F1.10 — the Waiting screen (spec)

The item file `roadmap/F1.10.md` is the spec; this note adds what it leaves open.

## What the card shows

| State of the question | Card |
|---|---|
| open, no answer | the question, what is paused, the answers, "Write my own answer" |
| open, answered here or elsewhere | the answer, "Continuing in a few seconds", Undo |
| the same, 12 seconds later | the answer, and that it is saved; no Undo |
| closed, with nothing of the owner's unsent | no card |
| closed, with text that was typed, or an answer or Undo that was refused | why, the text, Close |
| closed, after an answer or Undo whose reply was lost | that it may have been sent, Close |

An answer that could not be saved leaves the answers and the text where they are. The reason is under
the field for text, and under the buttons for an option.

## Decisions

- **The server's list decides what the card shows.** After an answer or an Undo the page reads the list
  again and shows what it says. It does not guess ahead. What the reply itself said is shown at once, so
  that a read that fails leaves nothing false on the card. Without a reply the card says that it does
  not know, until the list shows an answer.
- **The card stays while a reply is on its way**, so that a refusal has somewhere to be shown.
- **One notice in the card changes its words** from paused to answered to closed, so that a screen
  reader hears it from a place that was there before.
- **The focus is handed on.** When the part of the card that has the focus is replaced, the next part
  takes it: the first answer after Undo, the answer itself after a tap. It is not put on Undo, where a
  key held down would press it. If the card goes, the heading of the page gets it. A change from
  another device moves no focus unless the focus was in the part that went.
- **The buttons are off until the page has started**, as on `/pair`: a tap before that would do nothing.
- **The count comes from the same query as the screen**, read by the root route.
- **Opening the screen reads the list again**, though the shell has it, so that what is shown on arrival
  is current. A failure shows the failed screen. Once the screen is open, a tap on Waiting does not read
  again: a failure would take the screen away, and typed text with it. Signals keep the list current,
  and the shell says when it cannot be read.

## Access

No new server function. The three of F1.9 are behind `requireDevice`.

## Structure references

The canvas's boards `Factory-PhoneInbox` and `Factory-Inbox`: small line with project and feature, the
question as heading, a grey note on what is paused, a dark main button with "Recommended" at its end,
smaller buttons below, and a green note with Undo in their place. Left out: the round count beside the
title (the navigation has it), filters, pictures, and other kinds of card. Different: each answer has a
row of its own, because it carries a description. Archetype: the contract's "single decision card above
a list". Mobbin, for structure:

- One question with stacked full-width answers, answered by one tap:
  [Me+](https://mobbin.com/screens/594a1cfb-101c-40da-a436-ac6a44456820). Taken: the question directly
  above its answers.
- Choose, then confirm with a second button:
  [Coinbase](https://mobbin.com/screens/dc4c7f01-d06c-4417-b09b-d6374ff891c4). Rejected: the item asks
  for one tap, and Undo takes the place of the second.
- Taking back something that was sent, in the row itself:
  [GroupMe](https://mobbin.com/flows/dd986fb7-2086-42c3-8e85-944880538a06). Taken: the button to take
  it back sits beside what was sent.

## Where each criterion is checked

| Criterion | Test |
|---|---|
| tap, Undo shown, card and count go, still on Waiting | `e2e/waiting.spec.ts`, "one tap on the recommended answer" |
| Undo and focus | the same file, "Undo brings the answers back" |
| refused answers, and another device | the same file, "an answer that is empty, too long or not received", "an answer that comes second", "a question that was answered on another device", "a stopped run closes its question" |
| the same with a reply that is lost, a list that cannot be read, or a refusal that comes late | the same file, the tests from "an answer whose reply is lost" to "an Undo whose reply is lost" |
| typed text and a tap on Waiting | the same file, "a tap on Waiting when reads fail" |
| no recommended option | the same file, "without a recommended option" |
| the longest question at 360px | the same file, "the longest question" |
| empty, and its link | the same file, "with nothing waiting" |
| ready, loading, empty and failed | `e2e/surface-contract.spec.ts`, "`/waiting`, `<state>`" |
| the exemplar line | `test/surface-contract.test.ts` |
