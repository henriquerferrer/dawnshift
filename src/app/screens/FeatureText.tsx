import type { ReactNode } from "react";
import { type Block, blocksOf, partsOf } from "../feature-text.ts";

/** What a feature is, in the words of its item file. */
export function FeatureText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const blocks = blocksOf(text);
  for (let at = 0; at < blocks.length; ) {
    const { kind, text } = blocks[at] as Block;
    if (kind === "item") {
      const after = blocks.findIndex((block, index) => index > at && block.kind !== "item");
      const items = blocks.slice(at, after < 0 ? undefined : after);
      parts.push(
        <ul key={at} className="flex list-disc flex-col gap-1.5 pl-5">
          {items.map((item, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two items can say the same
            <li key={index}>{inline(item.text)}</li>
          ))}
        </ul>,
      );
      at += items.length;
      continue;
    }
    parts.push(
      kind === "heading" ? (
        <h3 key={at} className="pt-1 font-semibold text-ink">
          {inline(text)}
        </h3>
      ) : kind === "code" ? (
        <pre key={at} className="rounded-control bg-panel px-3 py-2 text-small whitespace-pre-wrap">
          {text}
        </pre>
      ) : (
        <p key={at}>{inline(text)}</p>
      ),
    );
    at++;
  }
  return <div className="flex flex-col gap-2.5 text-control text-body wrap-anywhere">{parts}</div>;
}

const inline = (text: string): ReactNode[] =>
  partsOf(text).map(({ kind, text }, index) => {
    if (kind === "plain") return text;
    return kind === "bold" ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the text it is from is not edited here
      <strong key={index} className="font-semibold">
        {inline(text)}
      </strong>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: as above
      <code key={index}>{text}</code>
    );
  });
