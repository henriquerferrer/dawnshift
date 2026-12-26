# ROADMAP (index)

Direction-level view only. **Backlog items live one file each under
`roadmap/`** (`roadmap/<ID>.md`, e.g. `roadmap/F1.1.md`) — see the sweap
playbook's **Backlog format** section for the item schema (frontmatter:
`id`, `title`, `status`, `depends_on`, `review-dimensions`, optional `followup_of` /
`harm` / `premise` / `blocked` / `handoff`; body: `## Spec` +
`## Acceptance` — or `## Hand-off` for a `status: attended` item, a
planned human hand-off that is never dispatched to an agent). Status truth is
the item files; this index never carries per-item status. Dropped items move to
`roadmap/archive/`.

## Milestones (priority order)

- F1 — One feature, start to finish: start a written-up Caduceus feature from your phone, answer when it asks, and it gets built, reviewed and merged

## Later milestones (sketch, not yet specced)

- F2 — Every project on one screen: the Floor, several projects, and what is stuck or waiting across them
- F3 — Planning from your phone: talk an idea through and get features ready to build
- F4 — When a milestone ends: the audit, the product check and their reports
