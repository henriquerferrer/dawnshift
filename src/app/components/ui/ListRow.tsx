import type { MouseEventHandler, ReactNode } from "react";
import { Icon } from "../Icon.tsx";

type Props = {
  title: string;
  /** A second, quieter line. */
  detail?: ReactNode;
  /** What stands before the title: a `StageIcon`. */
  icon?: ReactNode;
  /** What stands at the end: a `Tag`, or a time. */
  end?: ReactNode;
} & (
  | {
      /** Where the row leads. */
      href?: string;
      onClick?: MouseEventHandler<HTMLElement>;
      expanded?: never;
      children?: never;
    }
  | {
      href?: never;
      onClick: MouseEventHandler<HTMLElement>;
      /** For a row that opens in place, which has to be a button: whether it is open. */
      expanded: boolean;
      /** What it shows below itself while it is open. */
      children?: ReactNode;
    }
);

/** One row of a `<ul>`. It is a link with `href`, a button with only `onClick`, else plain. */
export function ListRow({ title, detail, icon, end, href, onClick, expanded, children }: Props) {
  const pressable = href !== undefined || onClick !== undefined;
  const Row = href !== undefined ? "a" : pressable ? "button" : "div";
  const chevron =
    expanded === undefined ? "M8 5l5 5-5 5" : expanded ? "M6 12l4-4 4 4" : "M6 8l4 4 4-4";
  return (
    <li className="border-b border-line last:border-b-0">
      <Row
        {...(href !== undefined && { href })}
        {...(Row === "button" && { type: "button" as const, "aria-expanded": expanded })}
        {...(onClick && { onClick })}
        className={`flex min-h-control w-full items-center gap-3 px-1 py-3 text-left ${
          pressable ? "cursor-pointer hover:bg-panel" : ""
        }`}
      >
        {icon}
        {/* On a phone, an end that would squeeze the title goes below it. */}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="flex min-w-0 flex-1 basis-40 flex-col gap-0.5">
            <span className="text-control font-semibold wrap-anywhere">{title}</span>
            {detail && <span className="text-small text-muted wrap-anywhere">{detail}</span>}
          </span>
          {end}
        </span>
        {pressable && (
          <span className="text-muted">
            <Icon strokes={chevron} />
          </span>
        )}
      </Row>
      {expanded && children}
    </li>
  );
}
