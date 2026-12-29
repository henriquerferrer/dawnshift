import type { Run } from "../../core/runs.ts";
import { follow } from "../agents/runner.ts";
import type { StageRunner } from "../loop/engine.ts";
import { inTurn } from "../projects/checkout.ts";
import { header } from "../projects/features.ts";
import { commitOf, sendIn } from "../workspace/commits.ts";
import { branchOf, createReview, projectOf } from "../workspace/folders.ts";
import { wasReviewed } from "./base.ts";
import { indented, ReviewResult, renderPrompt } from "./render.ts";
import { BEGIN, type Parts } from "./work.ts";

/** Where `sendIn` puts the diff, as a reviewer's container has it. */
const DIFF = "/work/in/review.diff";

const LOOKS = {
  reviewer: "A reviewer looks at the work",
  security_reviewer: "A security reviewer looks at the work",
} as const;

/**
 * One reviewer, or two for a feature tagged `security`, look at the commit that was taken out last.
 * Each is new: it has a clone and a session of its own, and hears nothing of what other agents said,
 * except for the findings that a fixer dismissed.
 */
export const reviewStage =
  (parts: Parts): StageRunner =>
  async (run, ctx) => {
    const { dir, agents } = parts;
    const { feature_body: feature } = run;
    // Until this review is over, there is no commit that the last review approved.
    ctx.save({ reviewed_sha: null });
    const dismissed = ctx
      .events()
      .filter(({ kind }) => kind === "dismissed")
      .map(({ text, detail }) => ({ finding: text, reason: detail ?? "" }));
    const findings: string[] = [];
    let reviewed: string | null = null;
    // One after the other, because agents of one run could reach each other.
    for (const role of rolesFor(run)) {
      const folder = createReview(dir, run);
      await parts.check(run, role, folder);
      const sent = await sendIn(dir, run, (of, to) => parts.inside(of, role, to), folder);
      reviewed ??= sent;
      if (sent !== reviewed) throw new Error("the work changed between its two reviews");
      ctx.note(LOOKS[role], sent);
      const events = agents.run({
        run,
        role,
        folder,
        prompt: BEGIN,
        brief: (claudeMd) => renderPrompt(role, { feature, claudeMd, diffPath: DIFF, dismissed }),
        schema: ReviewResult,
        signal: ctx.signal,
      });
      // Its session is not saved, because nobody goes on with it.
      const ending = await follow(events, { note: ctx.note, save: () => {} });
      if (ending.kind !== "finished") return ending;
      const { advisory } = ending.data;
      if (advisory.length > 0) ctx.note("The reviewer has some advice", advisory.join("\n"));
      findings.push(...ending.data.findings);
    }
    const [first, ...others] = findings.map((finding) => indented(finding.trim()));
    if (first !== undefined) return { kind: "findings", findings: [first, ...others] };
    ctx.save({ reviewed_sha: reviewed });
    return { kind: "done" };
  };

function rolesFor({ feature_body }: Run): (keyof typeof LOOKS)[] {
  const tags = header(feature_body).get("review-dimensions");
  if (tags === undefined) return ["reviewer"];
  // A list may go on below its key, up to the next one. Sweap's own readers do not see that.
  const [, below = ""] =
    /^review-dimensions:[^\n]*((?:\n(?![\w-]+:|---)[^\n]*)*)/m.exec(feature_body) ?? [];
  const isTagged = `${tags}${below}`
    .split(/[^\w-]+/)
    .some((tag) => tag.toLowerCase() === "security");
  return isTagged ? ["reviewer", "security_reviewer"] : ["reviewer"];
}

/** The findings in the event of a review, where the lines of one after its first are set in. */
export const findingsIn = (detail: string): string[] => detail.split(/\n(?! )/);

/**
 * Whether the last review approved what the run's branch is at now, but for merges of the default
 * branch.
 */
export async function isReviewed(dir: string, run: Run): Promise<boolean> {
  const project = projectOf(dir, run);
  return inTurn(async () => wasReviewed(project, run, await commitOf(project, branchOf(run))));
}
