// What the agents of each stage are told, and what they hand in. The texts are in `prompts/`, and
// vendor/sweap/VENDORED.md says where each comes from.
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Role } from "../container/container.ts";
import type { Dismissal } from "../loop/machine.ts";

const Text = z.string().regex(/\S/);

export const BuildResult = z.object({
  summary: Text.describe("What the feature does now, in one or two plain sentences"),
  tests: Text.describe("The output of the new tests: failing before the change, then passing"),
  notes: z
    .array(Text)
    .describe("Where the feature was out of date, and what you noticed and did not build"),
});
export type BuildResult = z.infer<typeof BuildResult>;

export const ReviewResult = z
  .object({
    verdict: z.enum(["approve", "needs-work"]).describe("approve only when findings is empty"),
    findings: z.array(Text).describe("What has to be fixed first: file and line, what, and why"),
    advisory: z.array(Text).describe("What does not keep this from being merged"),
  })
  .refine(({ verdict, findings }) => (verdict === "approve") === (findings.length === 0), {
    error: "a review either approves and has no findings, or needs work and has some",
  });
export type ReviewResult = z.infer<typeof ReviewResult>;

export const FixResult = z.object({
  summary: Text.describe("What was wrong and what you changed, in plain sentences"),
  dismissed: z
    .array(
      z.object({
        finding: Text.describe("The finding, as it was given to you"),
        reason: Text.describe("The evidence that it is wrong"),
      }),
    )
    .describe("The findings that you left as they were"),
  nothing_to_fix: Text.nullable().describe(
    "Why a failed check has no cause in the work, or null when that is not so",
  ),
});
export type FixResult = z.infer<typeof FixResult>;

const Project = z.object({
  /** The whole file of the feature, its header included. */
  feature: Text,
  /** Empty when the project has none. */
  claudeMd: z.string(),
});
const Worker = Project.extend({
  /** What the owner was asked in this run and has answered, oldest first. */
  answers: z.array(z.object({ question: z.string(), answer: z.string() })).readonly(),
});
const Reviewer = Project.extend({
  /** Where the diff is in the reviewer's container. */
  diffPath: Text,
  /** The findings that a fixer left as they were, from each fix of this run and not just the last. */
  dismissed: z.array(z.object({ finding: z.string(), reason: z.string() })).readonly(),
});

const INPUTS = {
  builder: Worker,
  fixer: Worker.extend({ findings: z.array(Text).min(1).readonly() }),
  reviewer: Reviewer,
  security_reviewer: Reviewer,
} satisfies Record<Role, z.ZodType>;

/** What the prompt of each role is made of. */
export type Inputs = { [R in Role]: z.input<(typeof INPUTS)[R]> };

const read = (name: string) =>
  readFileSync(new URL(`./prompts/${name}.md`, import.meta.url), "utf8");

const TEMPLATES: Readonly<Record<Role, string>> = {
  builder: read("builder"),
  fixer: read("fixer"),
  reviewer: read("reviewer"),
  security_reviewer: read("security-reviewer"),
};

/**
 * Dawnshift's rules for the role, and after them the feature and what else there is, marked as not
 * Dawnshift's own. Throws when an input is missing.
 */
export function renderPrompt<R extends Role>(role: R, inputs: Inputs[R]): string {
  const checked = INPUTS[role].safeParse(inputs);
  if (checked.error) {
    throw new Error(`cannot write the prompt of the ${role}: ${z.prettifyError(checked.error)}`);
  }
  const given: Partial<Inputs["fixer"] & Inputs["reviewer"]> = checked.data;
  const { feature, claudeMd, diffPath, findings, dismissed, answers } = given;
  // Made from the texts, so that none of them can hold it and end its own marking.
  const mark = `project-${hash("sha256", JSON.stringify(given)).slice(0, 32)}`;
  const block = (name: string, text: string) => `<${mark} name="${name}">\n${text}\n</${mark}>`;
  const list = (name: string, texts: string[]) =>
    texts.length > 0 ? block(name, texts.join("\n")) : "Nothing.";
  const values: Record<string, string | undefined> = {
    mark,
    diffPath,
    feature: feature && block("feature", feature),
    claudeMd: claudeMd?.trim() ? block("CLAUDE.md", claudeMd) : "The project has none.",
    findings: findings && list("findings", numbered(findings)),
    dismissed: dismissed && list("dismissed", numbered(dismissed.map(dismissal))),
    answers: answers && list("answers", answers.map(answered)),
  };
  // In one pass, so that a marker inside a project's text stays the text it is.
  return TEMPLATES[role].replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`the prompt of the ${role} has no ${name} to show`);
    return value;
  });
}

const numbered = (texts: readonly string[]) => texts.map((text, i) => `${i + 1}. ${text}`);
const dismissal = ({ finding, reason }: Dismissal) =>
  `Finding: ${finding}\nWhy the fixer left it: ${reason}`;
// An agent wrote the question. Its lines are indented, so that none looks like the owner's answer.
const answered = ({ question, answer }: Inputs["builder"]["answers"][number]) =>
  `Question: ${indented(question)}\nAnswer: ${indented(answer)}`;
/** The text with each line but its first set in. */
export const indented = (text: string) => text.replace(/\r\n|[\n\r\u2028\u2029]/g, "\n  ");
