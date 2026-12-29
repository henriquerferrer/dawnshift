import { useState } from "react";
import { Button } from "./ui/Button.tsx";

/** A text up to this size is shown whole. */
const WHOLE = { characters: 320, lines: 8 };
/** How much is shown of a longer one. */
const START = { characters: 240, lines: 5 };

function startOf(text: string): string {
  const lines = text.split("\n");
  if (text.length <= WHOLE.characters && lines.length <= WHOLE.lines) return text;
  const start = lines.slice(0, START.lines).join("\n").slice(0, START.characters);
  return `${start.trimEnd()} …`;
}

/** A text that can be long, such as a log: its start, and a button for the rest. */
export function LongText({ text, about }: { text: string; about: string }) {
  const [open, setOpen] = useState(false);
  const start = startOf(text);
  return (
    <div className="flex flex-col items-start gap-2.5">
      <p className="max-w-full text-control text-body whitespace-pre-line wrap-anywhere">
        {open ? text : start}
      </p>
      {start !== text && (
        <Button aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show all"}
          <span className="sr-only"> of: {about}</span>
        </Button>
      )}
    </div>
  );
}
