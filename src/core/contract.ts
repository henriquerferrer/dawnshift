import { z } from "zod";
import { LONGEST_ANSWER } from "./limits.ts";

/** What `GET /api/health` returns. */
export const Health = z.object({
  ok: z.literal(true),
  version: z.string(),
  schema: z.int(),
});
export type Health = z.infer<typeof Health>;

/** Where a run is in the loop. The design note's vocabulary. */
export const Stage = z.enum(["build", "review", "fix", "publish", "checks", "merge"]);
export type Stage = z.infer<typeof Stage>;

/** How a run is doing. `stopped` and `merged` are the end of it. */
export const Status = z.enum([
  "running",
  "waiting_answer",
  "waiting_usage",
  "stuck",
  "stopped",
  "merged",
]);
export type Status = z.infer<typeof Status>;

/**
 * What an event of a run tells: that it started, how a stage ended, why the run went on after a
 * wait, or that it was stopped. `closed`: a stopped run has no open pull request any more.
 * `dismissed` is a finding the fixer left as it was, with its reason
 * as the detail, and `note` is what a stage says about its own work.
 */
export const EventKind = z.enum([
  "started",
  "done",
  "findings",
  "nothing_to_fix",
  "asked",
  "usage_limit",
  "behind",
  "merging",
  "merged",
  "failed",
  "stuck",
  "answer",
  "usage_reset",
  "retry",
  "stopped",
  "closed",
  "dismissed",
  "note",
]);
export type EventKind = z.infer<typeof EventKind>;

/** What a signal can be about. `command`: the runner answered one. `alerts`: a subscription came or went. */
export const Topic = z.enum(["project", "run", "question", "command", "alerts", "runner"]);
export type Topic = z.infer<typeof Topic>;

/** Says that something changed, and never what: whoever hears it reads the thing again. */
export const Signal = z.object({ topic: Topic, id: z.string() });
export type Signal = z.infer<typeof Signal>;

/** What was wrong with a feature that could not be started. `missing`: the project does not have it. */
export const Unfit = z.enum(["not_ready", "done", "missing"]);
export type Unfit = z.infer<typeof Unfit>;

/** What the runner made of a command. `feature` is there when a start was refused because of it. */
export const CommandAnswer = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.json() }),
  z.object({ ok: z.literal(false), reason: z.string(), feature: Unfit.optional() }),
]);
export type CommandAnswer = z.infer<typeof CommandAnswer>;

/** A feature of a project, as its item file describes it. */
export const Feature = z.object({
  id: z.string(),
  title: z.string(),
  group: z.enum(["ready", "not_ready", "done"]),
  /** Why it is not ready. Null in the other groups. */
  reason: z.string().nullable(),
  /** The whole item file, its header included. */
  body: z.string(),
});
export type Feature = z.infer<typeof Feature>;

/** The payload of the command `start`. */
export const StartRun = z.object({ projectId: z.string(), featureId: z.string() });
export type StartRun = z.infer<typeof StartRun>;

/** The payload of the commands `stop` and `retry`. */
export const RunId = z.object({ id: z.int() });
export type RunId = z.infer<typeof RunId>;

/** What one check of the command `doctor` found. */
export const Diagnosis = z.object({
  name: z.string(),
  /** `skipped`: not looked at, because of an earlier failure. `note`: worth knowing, and no failure. */
  state: z.enum(["ok", "failed", "skipped", "note"]),
  says: z.string(),
  /** How to fix a failure, in one line. */
  fix: z.string().nullable(),
});
export type Diagnosis = z.infer<typeof Diagnosis>;

/** What an agent asks the owner. */
export const Question = z.object({
  text: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string() })),
});
export type Question = z.infer<typeof Question>;

/** The owner's answer: the label of an option, or their own words, which are kept as they are. */
export const AnswerRequest = z.union([
  z.strictObject({ id: z.int(), option: z.string() }),
  z.strictObject({ id: z.int(), text: z.string().max(LONGEST_ANSWER).regex(/\S/) }),
]);
export type AnswerRequest = z.infer<typeof AnswerRequest>;

/** What became of an answer. `answered`: there is one already, which comes with the refusal. */
export type AnswerResult =
  | { ok: true }
  | { ok: false; reason: "not_offered" | "closed" }
  | { ok: false; reason: "answered"; answer: string };

/** Where a browser gets its alerts, as its `PushSubscription` writes itself down. */
export const AlertSubscription = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(1000),
  /** A point on the curve P-256 and 16 random bytes, in base64url. */
  keys: z.object({
    p256dh: z.string().regex(/^B[\w-]{86}$/),
    auth: z.string().regex(/^[\w-]{22}$/),
  }),
});
export type AlertSubscription = z.infer<typeof AlertSubscription>;

/** What the runner sends to a device, whose service worker shows it. */
export type Alert = {
  title: string;
  body: string;
  /** The screen it opens, as a path. */
  url: string;
  /** The device shows an alert in place of one with the same tag. */
  tag: string;
};

/** What a device sends to be paired. */
export const PairRequest = z.object({
  code: z.string().max(100),
  /** Shown in a terminal by `dawnshift devices`, where a control character could do harm. */
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^\P{Cc}*$/u),
});
export type PairRequest = z.infer<typeof PairRequest>;

/** Why a code did not pair a device. A used, a wrong and an old code are all `wrong_code`. */
export type PairRefusal = "wrong_code" | "too_many_tries";
