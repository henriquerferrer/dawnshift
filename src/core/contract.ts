import { z } from "zod";

/** What `GET /api/health` returns. */
export const Health = z.object({
  ok: z.literal(true),
  version: z.string(),
  schema: z.int(),
});
export type Health = z.infer<typeof Health>;
