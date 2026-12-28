import type { Stage, Status } from "../../../core/contract.ts";

type Look = {
  words: string;
  /** Its colour on its soft ground. */
  colours: string;
  /** The strokes of its icon, on a 20 by 20 grid. */
  icon: string;
};

const GREY = "bg-panel text-body";
const NEEDS_YOU = "bg-needs-you-soft text-needs-you";

/** How each stage and status looks. Colours follow clause 8 of the surface contract. */
export const LOOKS: Record<Stage | Status, Look> = {
  build: {
    words: "Build",
    colours: "bg-build-soft text-build",
    icon: "M7 6l-4 4 4 4M13 6l4 4-4 4",
  },
  review: {
    words: "Review",
    colours: "bg-review-soft text-review",
    icon: "M3 10s2.5-4.5 7-4.5S17 10 17 10s-2.5 4.5-7 4.5S3 10 3 10zM10 8.3a1.7 1.7 0 100 3.4 1.7 1.7 0 000-3.4",
  },
  fix: {
    words: "Fix",
    colours: GREY,
    icon: "M4 16l1-3.5L13.5 4 16 6.5 7.5 15zM11.5 6L14 8.5",
  },
  publish: { words: "Publish", colours: GREY, icon: "M10 13V4M6 7.5L10 3.5l4 4M4 13v3h12v-3" },
  checks: {
    words: "Checks",
    colours: "bg-checks-soft text-checks",
    icon: "M4 5h12M4 10h12M4 15h7",
  },
  merge: {
    words: "Merge",
    colours: GREY,
    icon: "M6 7v6M6 3.5a1.75 1.75 0 100 3.5 1.75 1.75 0 000-3.5M6 13a1.75 1.75 0 100 3.5A1.75 1.75 0 006 13M14 13a1.75 1.75 0 100 3.5 1.75 1.75 0 000-3.5M14 13V8c0-1.5-1-2.5-2.5-2.5H10",
  },
  running: { words: "Running", colours: GREY, icon: "M6 4l10 6-10 6z" },
  waiting_answer: {
    words: "Waiting for you",
    colours: NEEDS_YOU,
    icon: "M3 11l2.5-6h9L17 11v4.5H3zM3 11h4l1 2h4l1-2h4",
  },
  waiting_usage: {
    words: "Waiting for usage",
    colours: GREY,
    icon: "M10 3a7 7 0 100 14 7 7 0 000-14M10 6.5V10l2.5 1.5",
  },
  stuck: {
    words: "Stuck",
    colours: NEEDS_YOU,
    icon: "M10 3a7 7 0 100 14 7 7 0 000-14M10 6.5v4M10 13.2v.1",
  },
  stopped: { words: "Stopped", colours: GREY, icon: "M6 6h8v8H6z" },
  merged: { words: "Merged", colours: "bg-done-soft text-done", icon: "M4 10.5l4 4 8-9" },
};
