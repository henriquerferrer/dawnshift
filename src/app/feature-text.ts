// Reads the text of an item file, which is Markdown, as far as such files use it. What it does not
// know stays as it was written.

export type Block = { kind: "heading" | "item" | "text" | "code"; text: string };
export type Part = { kind: "plain" | "bold" | "code"; text: string };

/** The parts of the text from top to bottom, without the title it starts with. */
export function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  /** The item or text that the next line can go on with. */
  let open: Block | undefined;
  let quoting = false;
  const add = (kind: Block["kind"], text: string) => {
    const block = { kind, text };
    blocks.push(block);
    return block;
  };
  const lines = text.trim().split(/\r?\n/);
  if (/^# /.test(lines[0] ?? "")) lines.shift();
  while (lines.length > 0) {
    const line = (lines.shift() as string).trim();
    if (line.startsWith("```")) {
      const end = lines.findIndex((other) => other.trim().startsWith("```"));
      const code = lines.splice(0, end < 0 ? lines.length : end + 1);
      if (end >= 0) code.pop();
      add("code", code.join("\n"));
      open = undefined;
      continue;
    }
    const [, heading] = /^#{1,6} +(.*)$/.exec(line) ?? [];
    const [, item] = /^[-*+] +(.*)$/.exec(line) ?? [];
    const quoted = line.startsWith(">");
    const words = line.replace(/^> ?/, "");
    if (quoted !== quoting) open = undefined;
    quoting = quoted;
    if (heading !== undefined) {
      add("heading", heading);
      open = undefined;
    } else if (item !== undefined) open = add("item", item);
    else if (words === "") open = undefined;
    else if (open && !/^\d+[.)] /.test(words)) open.text += ` ${words}`;
    else open = add("text", words);
  }
  return blocks;
}

/** What is bold and what is code in a line. */
export function partsOf(text: string): Part[] {
  const parts: Part[] = [];
  for (const [whole, code, bold] of text.matchAll(
    /`([^`]+)`|\*\*(?=\S)(.+?)(?<=\S)\*\*|[^`*]+|[`*]/g,
  )) {
    const last = parts.at(-1);
    if (code !== undefined) parts.push({ kind: "code", text: code });
    else if (bold !== undefined) parts.push({ kind: "bold", text: bold });
    else if (last?.kind === "plain") last.text += whole;
    else parts.push({ kind: "plain", text: whole });
  }
  return parts;
}
