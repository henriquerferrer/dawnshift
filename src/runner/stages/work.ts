// What building and fixing have in common: an agent works in the run's clone, and what it hands over
// is looked at in Dawnshift's own checkout before it counts.
import type { ChildProcess } from "node:child_process";
import type { z } from "zod";
import type { Run, RunEvent } from "../../core/runs.ts";
import { type AgentRunner, follow } from "../agents/runner.ts";
import type { Role } from "../container/container.ts";
import type { Context } from "../loop/engine.ts";
import type { Outcome } from "../loop/machine.ts";
import { git, withFreshCheckout } from "../projects/checkout.ts";
import {
  type Command,
  checkedOut,
  type Inside,
  lastMet,
  Refused,
  sendIn,
  takeOut,
  uncommitted,
} from "../workspace/commits.ts";
import { branchOf, createWorkspace, projectOf } from "../workspace/folders.ts";
import { mixedUp, ownerOnly, readDiff, statusIn } from "./owner-only.ts";

/** What the stages work with. */
export type Parts = {
  /** The data folder. */
  dir: string;
  agents: AgentRunner;
  /**
   * Opens the way to the containers of a role, and throws `Stuck` when they are not closed as they
   * should be. `folder` is `build` or a `review-<n>`.
   */
  check: (run: Run, role: Role, folder: string) => Promise<void>;
  /** Runs a command in a container of that role. */
  inside: (run: Run, role: Role, command: Command) => ChildProcess;
};

/** What a new agent is told to begin with. What it has to know is in its brief. */
export const BEGIN = "Begin.";

/** What came out of the clone since the stage began. */
export type Commits = {
  /** Whether there is a commit that is not just one of the default branch. */
  isNew: boolean;
  /** Whether the run's branch is at another commit. */
  hasMoved: boolean;
};

export const NO_COMMIT = "There is no new commit.";

type Task<T> = {
  role: "builder" | "fixer";
  /** The event that says that the stage has begun. */
  begins: string;
  brief: (claudeMd: string) => string;
  schema: z.ZodType<T>;
  /** What is wrong with the result, given the commits that came with it. */
  problems: (result: T, commits: Commits) => string[];
  /** What the event about the finished work says. */
  report: (result: T) => string;
  outcome: (result: T) => Outcome;
};

/** Lets the agent work until what it hands over can be taken. It gets one chance to put it right. */
export async function work<T>(
  parts: Parts,
  run: Run,
  ctx: Context,
  task: Task<T>,
): Promise<Outcome> {
  const { dir, agents } = parts;
  const { role, begins, brief, schema } = task;
  const wentBack = `The work went back to the ${role}`;
  const inside: Inside = (of, command) => parts.inside(of, role, command);
  // Of an earlier try, which may have ended at any point.
  const notes = ofThisStage(ctx.events(), run).filter(({ kind }) => kind === "note");
  let began = notes.find(({ text }) => text === begins)?.detail;
  let session = began ? run.session_id : null;
  let back = run.sent_back ? (notes.findLast(({ text }) => text === wentBack)?.detail ?? "") : null;
  let answer = ctx.answer();

  await parts.check(run, role, "build");
  for (;;) {
    const sent = await sendIn(dir, run, inside);
    if (!began) {
      // The session saved in the run is that of an earlier stage.
      ctx.save({ session_id: null, branch: branchOf(run), workspace: createWorkspace(dir, run) });
      ctx.note(begins, sent);
      began = sent;
    }
    const events = agents.run({
      run,
      role,
      prompt: BEGIN,
      brief,
      schema,
      resume: session,
      answer,
      signal: ctx.signal,
      ...(back !== null && { message: comesBack(back, branchOf(run)) }),
    });
    const ending = await follow(events, {
      note: ctx.note,
      save: (changes) => {
        session = changes.session_id ?? session;
        ctx.save(changes);
      },
    });
    if (ending.kind !== "finished") return ending;

    const problems = await lookAt(parts, run, inside, began, (commits) =>
      task.problems(ending.data, commits),
    );
    if (problems.length === 0) {
      ctx.note(`The ${role} is done`, task.report(ending.data));
      return task.outcome(ending.data);
    }
    const reason = problems.join("\n");
    if (back !== null) return { kind: "stuck", reason };
    // The reason first: a try after this one has to find it once the run says that work came back.
    ctx.note(wentBack, reason);
    ctx.save({ sent_back: 1 });
    back = reason;
    // It has the answer by now.
    answer = undefined;
  }
}

/** The events since the run came into the stage it is in. */
function ofThisStage(events: RunEvent[], { stage }: Run): RunEvent[] {
  return events.slice(events.findLastIndex((event) => event.stage !== stage) + 1);
}

const comesBack = (
  reason: string,
  branch: string,
) => `Dawnshift looked at your work and cannot take it like this:

${reason}

Put that right on the branch ${branch} in your clone, the only one that Dawnshift takes commits from. \
Do not change the commits that are in \`origin/\`: add new ones. Then hand in the whole result \
again, with what you handed in before. \
When it cannot be put right, say why in the summary. Your work comes back only once: if this is still \
so the next time, the owner has to look at it.`;

/** What is wrong with the work that is in the clone now. Takes its commits out. */
async function lookAt(
  { dir }: Parts,
  run: Run,
  inside: Inside,
  began: string,
  problemsWith: (commits: Commits) => string[],
): Promise<string[]> {
  const problems: string[] = [];
  let commit: string;
  try {
    const left = await uncommitted(run, inside);
    if (left.length > 0) problems.push(`Not everything is committed:\n${firstOf(left)}`);
    // The commits may be on that one, and the next agent would start there.
    const [now, branch] = [await checkedOut(run, inside), branchOf(run)];
    if (now !== branch) {
      problems.push(`${now || "No branch"} is checked out, and not ${branch}.`);
    }
    commit = await takeOut(dir, run, inside);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return [...problems, error.message];
  }

  const project = projectOf(dir, run);
  const { defaultBranch } = project;
  const { feature_id: id } = run;
  return withFreshCheckout(project, async () => {
    const others = [`^${began}`, `^refs/remotes/origin/${defaultBranch}`];
    const own = await git(project, "rev-list", "--max-count=1", commit, ...others);
    problems.push(...problemsWith({ isNew: own !== "", hasMoved: commit !== began }));

    const { path, status } = await statusIn(project, id, commit);
    if (status !== "done") problems.push(`${path} does not say \`status: done\`.`);

    const [from, ...more] = await lastMet(project, commit);
    if (from === undefined || more.length > 0) {
      const merge = `Merge \`origin/${defaultBranch}\` into it`;
      problems.push(`It is not clear where the branch left \`${defaultBranch}\`. ${merge}.`);
      return problems;
    }
    const diff = await readDiff(project, id, from, commit);
    const refused = ownerOnly(diff);
    if (refused.length > 0) {
      problems.push(`The work changes what only the owner may change:\n${firstOf(refused)}`);
    }
    const mixUps = mixedUp(diff).map(({ path, other }) => `${path} with ${other}`);
    if (mixUps.length > 0) {
      const names =
        "It takes names that differ in capitals, or in how an accent is written, for one";
      problems.push(
        `A Mac would mix up what the work adds with what is on the branch or on \`${defaultBranch}\`. ${names}:\n${firstOf(mixUps)}`,
      );
    }
    return problems;
  });
}

const MOST_LINES = 20;

function firstOf(lines: string[]): string {
  const more = lines.length - MOST_LINES;
  return [...lines.slice(0, MOST_LINES), ...(more > 0 ? [`and ${more} more`] : [])].join("\n");
}
