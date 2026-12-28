import type { ComponentProps } from "react";

const KINDS = {
  main: "min-h-control-main border-ink bg-ink text-reading font-semibold text-white hover:border-body hover:bg-body",
  other:
    "min-h-control border-control-line bg-white text-control font-medium text-ink hover:bg-panel",
};
const OFF =
  "disabled:cursor-default disabled:border-line disabled:bg-panel disabled:text-muted aria-disabled:cursor-default aria-disabled:border-line aria-disabled:bg-panel aria-disabled:text-muted";

/** The look of a button, for a link that stands where a button would. */
export const buttonLook = (kind: keyof typeof KINDS): string =>
  `inline-flex cursor-pointer items-center justify-center gap-2 rounded-control border px-4.5 py-2 ${KINDS[kind]}`;

type Props = Omit<ComponentProps<"button">, "className" | "style" | "aria-disabled"> & {
  /** `main` is the one main action of a screen. */
  kind?: keyof typeof KINDS;
  /** Its work is under way: it ignores presses, and keeps the focus that `disabled` would lose. */
  busy?: boolean;
};

export function Button({ kind = "other", busy = false, type = "button", onClick, ...rest }: Props) {
  return (
    <button
      {...rest}
      type={type}
      aria-disabled={busy || undefined}
      // Without its default, a busy submit button does not send its form again.
      onClick={busy ? (event) => event.preventDefault() : onClick}
      className={`${buttonLook(kind)} ${OFF}`}
    />
  );
}
