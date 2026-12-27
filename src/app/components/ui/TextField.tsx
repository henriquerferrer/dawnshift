import { type ComponentProps, useId } from "react";
import { Icon } from "../Icon.tsx";
import { LOOKS } from "./looks.ts";

type Props = {
  label: string;
  help?: string;
  /** Why what was typed is refused, and what to do. */
  error?: string | undefined;
  /** Takes several lines of text. */
  multiline?: boolean;
} & Pick<
  ComponentProps<"input">,
  | "autoCapitalize"
  | "autoComplete"
  | "defaultValue"
  | "disabled"
  | "maxLength"
  | "name"
  | "placeholder"
  | "required"
  | "value"
> & {
    onChange?: (event: { currentTarget: { value: string } }) => void;
  };

export function TextField({ label, help, error, multiline = false, ...rest }: Props) {
  const id = useId();
  const field = {
    ...rest,
    id,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": help ? `${id}-help ${id}-error` : `${id}-error`,
    className: `min-h-control w-full rounded-control border bg-white px-3.5 py-2.5 text-reading text-ink placeholder:text-muted disabled:bg-panel disabled:text-muted ${
      error ? "border-needs-you" : "border-field-line"
    }`,
  };
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-control font-semibold">
        {label}
      </label>
      {multiline ? <textarea {...field} rows={3} /> : <input {...field} type="text" />}
      {help && (
        <p id={`${id}-help`} className="text-small text-muted">
          {help}
        </p>
      )}
      {/* Always there, so that a screen reader hears a reason that arrives later. */}
      <div id={`${id}-error`} aria-live="polite">
        {error && (
          <p className="flex gap-1.5 text-small font-medium text-needs-you">
            <Icon strokes={LOOKS.stuck.icon} />
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
