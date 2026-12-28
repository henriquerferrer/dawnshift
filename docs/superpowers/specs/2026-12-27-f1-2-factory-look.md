# F1.2 — the Factory look (spec)

The item file `roadmap/F1.2.md` is the spec; this note adds what it leaves open.

## Decisions

- **The gallery is a page of its own, not a route.** `just gallery` serves `src/app/gallery/` with
  its own Vite config. It is not in the app's build or its route tree, so F1.3's route check and
  F1.4's pairing need no exception for it.
- **Tailwind's own theme is not loaded.** A class such as `bg-red-500` therefore produces nothing;
  colours, type sizes and control heights come from `theme.css`.
- **Round brackets are refused like square ones**, a plain token such as `w-(--container-dialog)`
  included, by the owner's answer of 2026-12-27. What a screen lacks gets a class in `theme.css`.
- **Colour by name.** `src/app/components/ui/looks.ts` gives each stage and status of the design
  note its word, icon and colours, following clause 8 of the surface contract: build is blue, review
  magenta, checks amber, merged green, a waiting answer and a stuck run yellow, the rest grey.
  The names are zod enums in `src/core/contract.ts`, where F1.6 and F1.15 look for them.
- **`ConfirmDialog` includes the button that opens it.** Safari does not focus a button when it is
  tapped, so the browser cannot be trusted to know where focus should return.
- **A busy button stays focusable** and ignores presses, so focus is not lost while it works.
- **`Skeleton` carries its own words**, because clause 9 wants loading said in plain words.
- **Shared controls take no `className` or `style`.** A screen that needs another look adds it here.

## Structure references

The look is the canvas's boards `Factory-PhoneInbox`, `Factory-Project` and `Factory-Run`: button
heights and radii, the 30px icon square, the tag, the grey notice, and the icons.
Mobbin, for structure:

- Confirmation as a small centred dialog, question as title, one sentence, cancel beside the action:
  [Relume](https://mobbin.com/screens/4bc93d85-683e-4461-8e1a-fd1b519f240d),
  [Pinterest](https://mobbin.com/screens/6463a124-31c3-482e-85e3-31e645d1c3af). Taken: equal-width
  buttons side by side. Left out: the red button, because stage colours are the only hue.
- Row with an icon, a title, a second line and something at the end:
  [Splitwise](https://mobbin.com/screens/9f36de33-ee48-426a-b3df-65cba508f5b2),
  [Starling](https://mobbin.com/screens/483dad80-d590-42a3-9c6d-9d1f726b3107). Taken: hairlines
  between rows and a chevron on a row that can be pressed.

## Where each criterion is checked

| Criterion | Test |
|---|---|
| raw values refused, with file and line; shipped code passes; `just lint` runs it | `test/check-ui-values.test.ts` |
| contrast of the field line | `test/theme.test.ts` |
| each control and state, axe, 44px, no other host | `e2e/gallery.spec.ts` |
| `ConfirmDialog` focus and Escape | `e2e/gallery.spec.ts` |
| the built app uses the theme and its own font file | `e2e/app.spec.ts` |
