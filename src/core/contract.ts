import { z } from "zod";

/** What `GET /api/health` returns. */
export const Health = z.object({
  ok: z.literal(true),
  version: z.string(),
  schema: z.int(),
});
export type Health = z.infer<typeof Health>;

/** What a signal can be about. `command`: the runner answered one. `alerts`: a subscription came or went. */
export const Topic = z.enum(["project", "run", "question", "command", "alerts", "runner"]);
export type Topic = z.infer<typeof Topic>;

/** Says that something changed, and never what: whoever hears it reads the thing again. */
export const Signal = z.object({ topic: Topic, id: z.string() });
export type Signal = z.infer<typeof Signal>;

/** What the runner made of a command. */
export const CommandAnswer = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.json() }),
  z.object({ ok: z.literal(false), reason: z.string() }),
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
