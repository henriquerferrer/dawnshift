# Surface contract

Version 1 · 2026-12-26. What every Dawnshift screen shares. It changes only in
`/sweap:roadmap`, or in a PR that closes the look-over item (F1.19). One exception:
F1.10 fills in the exemplar line.

**Aesthetic:** a calm, monochrome control room: white ground, near-black ink,
Inter, hairline borders, and one colour per stage as the only hue.
**Source:** the "Factory" page of the owner's canvas (claude.ai/artifact/AU6jsg7HEhu8NRxkkSzsaE).
**Exemplar:** `/waiting`, the screen that later ones are compared with.

1. **Shell.** Every route mounts `AppShell`: one `h1`, one `main`, and the main
   navigation. Exception: `/pair` has no navigation.
2. **Navigation.** Waiting, Runs, Project, in that order. Below 900px it is a
   bar fixed to the bottom; from 900px it is a left sidebar. Waiting carries the
   count of things that need the owner. Floor and Reports appear when they exist.
3. **Routes, not overlays.** Every destination is a URL and Back returns to where
   you came from. The only overlay is the confirmation for Stop; closing it
   returns focus to the button that opened it.
4. **Where actions land.** Start → that run. Answer → stays on Waiting. Stop and
   Retry → stay where they were pressed. An alert opens the run or the question
   it is about.
5. **Width.** Works from 360px with no sideways scroll. Reading column up to
   640px; gutters 20px on phones, 28px from 900px.
6. **Controls.** Main action 52px high, others 48px, never under 44px. One main
   action per screen. A text link is never used as a button.
7. **Type.** Inter. 26/22/16/15/13px; nothing under 12px. Sentence case.
8. **Stage colours.** Build blue, Review magenta, Checks amber, Done green, Needs
   you yellow, everything else grey. Always with a word or an icon, never alone.
9. **States.** Every screen that reads data has loading, empty and failed states
   in plain words. A failed read is never shown as empty, and offers Retry. When
   the connection drops, or the runner is not answering, the screen says so and
   keeps what it last showed.
10. **Time.** Stored in UTC, shown in the device's time zone, 24-hour clock.
11. **Light only.** Both system themes get the light palette in F1.

| Area | Route | Structure |
|---|---|---|
| Waiting | `/waiting` | single decision card above a list |
| Runs | `/runs` | sends you on to the open or latest run, else an empty state |
| Run | `/runs/:id` | vertical activity timeline with a status header |
| Project | `/projects/:id` | grouped list with one action per row |
| Pair | `/pair` | single-field form |
