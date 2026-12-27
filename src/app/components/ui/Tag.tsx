import type { Stage, Status } from "../../../core/contract.ts";
import { LOOKS } from "./looks.ts";

/** The name of a stage or status, in its colours. */
export function Tag({ name }: { name: Stage | Status }) {
  const { words, colours } = LOOKS[name];
  return (
    <span
      className={`inline-block flex-none rounded-tag px-2 py-1 text-small font-semibold ${colours}`}
    >
      {words}
    </span>
  );
}
