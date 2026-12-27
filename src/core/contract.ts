import { z } from "zod";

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
