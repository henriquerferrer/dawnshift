import type { Stage, Status } from "../../../core/contract.ts";
import { Icon } from "../Icon.tsx";
import { LOOKS } from "./looks.ts";

/** The square icon of a stage or status. A screen reader hears its name. */
export function StageIcon({ name }: { name: Stage | Status }) {
  const { words, colours, icon } = LOOKS[name];
  return (
    <span
      role="img"
      aria-label={words}
      className={`inline-flex size-7.5 flex-none items-center justify-center rounded-icon ${colours}`}
    >
      <Icon strokes={icon} />
    </span>
  );
}
