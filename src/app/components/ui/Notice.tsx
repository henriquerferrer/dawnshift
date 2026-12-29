import type { ReactNode } from "react";
import { Icon } from "../Icon.tsx";
import { LOOKS } from "./looks.ts";

const KINDS = {
  information: { colours: "bg-panel text-body", icon: LOOKS.waiting_usage.icon },
  done: LOOKS.merged,
  "needs-you": LOOKS.stuck,
};

type Props = {
  kind?: keyof typeof KINDS;
  /** Without words it takes no room. */
  children: ReactNode;
  /** A `Button`, such as Undo or Retry. */
  action?: ReactNode;
  /** For words that go with a status that is announced already: they are there to be read. */
  quiet?: boolean;
};

/**
 * Its words are a status message unless it is `quiet`, so a screen reader can say them when they arrive or change. To be
 * sure that a change is heard, keep the notice on the page and change its words.
 */
export function Notice({ kind = "information", children, action, quiet = false }: Props) {
  const { colours, icon } = KINDS[kind];
  const look = `flex flex-wrap items-center gap-3 rounded-control px-4 py-3 text-control ${colours}`;
  return (
    <div className={children ? look : ""}>
      {children && <Icon strokes={icon} />}
      <div role={quiet ? "note" : "status"} className="min-w-0 flex-1 wrap-anywhere">
        {children}
      </div>
      {action}
    </div>
  );
}
