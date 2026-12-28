// Runs Dawnshift's own copy of sweap's merge driver. It is the one way to merge a pull request.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { clock } from "../../core/clock.ts";
import {
  DRIVER_NOTES,
  environment,
  hasNotes,
  runIn,
  TIME_LIMIT,
  withFreshCheckout,
} from "../projects/checkout.ts";
import { type Project, readProject } from "../projects/project.ts";

const start = promisify(execFile);

/** A failed check, and the number of its job on GitHub, which leads to its log. */
export type Check = { name: string; job: number };

export type Answer =
  | { kind: "merged" }
  | { kind: "merging" }
  /** Nothing is decided yet. */
  | { kind: "again" }
  /** The default branch has commits that the pull request lacks. */
  | { kind: "behind" }
  | { kind: "code_failure"; checks: Check[] }
  | { kind: "stuck"; reason: string };

export type RerunAnswer = { kind: "again" } | { kind: "refused"; reason: string };

/** The programs to run, and what the driver finds in its environment besides the login. */
export type Programs = { hooks: string; gh: string; env: Record<string, string> };

const PROGRAMS: Programs = {
  hooks: fileURLToPath(new URL("../../../vendor/sweap/hooks/", import.meta.url)),
  gh: "gh",
  env: {},
};

const PROJECT_NOTES = `the project has files in ${DRIVER_NOTES}, where the merge driver keeps its own`;

/** How long the driver may find no check, or somebody else at work. */
const PATIENCE = 30 * 60_000;

/**
 * Asks the driver once about the pull request, which it merges when its checks have passed. What
 * it checks in the clone is the default branch as it is now. `dir` is the data folder.
 */
export async function tick(dir: string, pr: number, programs = PROGRAMS): Promise<Answer> {
  const project = readProject(dir);
  return withFreshCheckout(project, async () => {
    // The driver believes its notes, such as one that says the pull request has merged.
    if (await hasNotes(project)) return { kind: "stuck", reason: PROJECT_NOTES };
    const { word, reason, line, status } = await drive(project, programs, "tick", `${pr}`);
    const waits = word === "missing" || word.startsWith("held-by:");
    if (hasWaitedTooLong(project, pr, waits)) return { kind: "stuck", reason };
    if (waits) return { kind: "again" };
    switch (word) {
      case "merged":
        return status === 0 ? { kind: "merged" } : { kind: "stuck", reason };
      case "merging":
      case "behind":
        return { kind: word };
      case "pending":
      case "green":
      case "superseded":
        return { kind: "again" };
      case "failed":
        return explain(project, pr, reason, programs);
      case "undecidable":
      case "timed_out":
      case "attended":
        return { kind: "stuck", reason };
      default:
        return { kind: "stuck", reason: `the merge driver said ${line || "nothing"}` };
    }
  });
}

/** Runs the failed checks of the pull request again, which the driver allows once for a commit. */
export async function rerun(
  dir: string,
  pr: number,
  reason: string,
  programs = PROGRAMS,
): Promise<RerunAnswer> {
  const project = readProject(dir);
  return withFreshCheckout(project, async () => {
    if (await hasNotes(project)) return { kind: "refused", reason: PROJECT_NOTES };
    const said = await drive(project, programs, "rerun", `${pr}`, "--reason", reason);
    if (said.word === "pending") return { kind: "again" };
    return { kind: "refused", reason: said.word === "refused" ? said.reason : said.line };
  });
}

type Said = { word: string; reason: string; line: string; status: number };

/** Runs the driver in the clone, and returns the line it ends with. */
async function drive(project: Project, programs: Programs, ...args: string[]): Promise<Said> {
  const script = join(programs.hooks, "sweap-merge.sh");
  let login: Record<string, string>;
  try {
    login = await logIn(project, programs);
  } catch (error) {
    const reason = `no login for GitHub: ${(error as Error).message.trim().replace(/\s+/g, " ")}`;
    return { word: "failed", reason, line: reason, status: 1 };
  }
  const extra = { ...programs.env, ...login };
  const { status, stdout, stderr } = await runIn(project, "/bin/bash", [script, ...args], extra);
  const line = (stdout.trim() || stderr.trim()).split("\n").at(-1) ?? "";
  const [, word = "", reason = ""] = /^(\S*)\s*(.*)$/.exec(line) ?? [];
  return { word, reason, line, status };
}

/**
 * The owner's login for GitHub, for programs that work in the clone. They get it without the
 * owner's home folder, whose settings could have git run something of the project.
 */
async function logIn(project: Project, { gh }: Programs): Promise<Record<string, string>> {
  const env = { ...process.env, PATH: environment(project).PATH };
  const { stdout } = await start(gh, ["auth", "token"], { env, timeout: TIME_LIMIT });
  return { HOME: "/var/empty", GH_TOKEN: stdout.trim() };
}

/** Whether the driver has had to wait for half an hour. Noted in a file, to outlive a restart. */
function hasWaitedTooLong({ checkout }: Project, pr: number, waits: boolean): boolean {
  const note = join(checkout, DRIVER_NOTES, `${pr}.waits-since`);
  const now = clock.now();
  const since = (waits && existsSync(note) && Number(readFileSync(note, "utf8"))) || now;
  if (waits && now - since < PATIENCE) {
    mkdirSync(dirname(note), { recursive: true });
    writeFileSync(note, `${since}`);
    return false;
  }
  // Also once it was too long, so that a Retry has its own half hour.
  rmSync(note, { force: true });
  return waits;
}

/** Tells what a `failed` is about. Only a check that ran and failed is for the code to answer. */
async function explain(
  project: Project,
  pr: number,
  reason: string,
  programs: Programs,
): Promise<Answer> {
  const checks: Check[] = [];
  let withoutVerdict = false;
  for (const { run_id, attempt } of failedRuns(project, pr, reason)) {
    for (const { id: job, name, conclusion } of await jobsOf(project, programs, run_id, attempt)) {
      if (conclusion !== "failure") continue;
      if (name === "review" && !(await wantsChanges(project, programs, job))) withoutVerdict = true;
      else checks.push({ name, job });
    }
  }
  if (checks.length > 0) return { kind: "code_failure", checks };
  if (withoutVerdict) return { kind: "stuck", reason: "the review check failed without a verdict" };
  return { kind: "stuck", reason };
}

const Run = z.object({ run_id: z.int(), attempt: z.int() });
type Run = z.infer<typeof Run>;

/** What the driver notes about a pull request, as far as it is needed here. */
const Notes = z.object({
  head: z.string(),
  /** The workflows that have to pass, by path. */
  expected: z.array(z.string()),
  /** The newest run of each workflow on that head. */
  observed: z.record(
    z.string(),
    Run.extend({ status: z.string(), conclusion: z.string().nullable() }),
  ),
  /** `issued` are the numbers of those `runs` that GitHub did run again. */
  reruns: z
    .array(z.object({ head: z.string(), runs: z.array(Run), issued: z.array(z.int()) }))
    .default([]),
});

/**
 * The failed runs that the driver's reason is about. It also says `failed` when the merge gate
 * refuses or something is missing, and its notes may then still hold a failure from before.
 */
function failedRuns({ checkout }: Project, pr: number, reason: string): Run[] {
  const path = join(checkout, DRIVER_NOTES, `${pr}.json`);
  if (!existsSync(path)) return [];
  const notes = Notes.safeParse(JSON.parse(readFileSync(path, "utf8")));
  // Such as the notes about a pull request that was closed before the first look at its checks.
  if (!notes.success) return [];
  const { head, expected, observed, reruns } = notes.data;
  if (!expected.some((workflow) => reason.startsWith(`${workflow} `))) return [];
  // GitHub may still show a run as it was before it ran again.
  const again = reruns
    .filter((rerun) => rerun.head === head)
    .flatMap(({ runs, issued }) => runs.filter(({ run_id }) => issued.includes(run_id)));
  return expected.flatMap((workflow) => {
    const run = observed[workflow];
    if (run?.status !== "completed" || run.conclusion !== "failure") return [];
    const { run_id, attempt } = run;
    if (again.some((old) => old.run_id === run_id && attempt <= old.attempt)) return [];
    return [{ run_id, attempt }];
  });
}

const Jobs = z.object({
  jobs: z.array(z.object({ id: z.int(), name: z.string(), conclusion: z.string().nullable() })),
});
type Job = z.infer<typeof Jobs>["jobs"][number];

/** The jobs of a run, which GitHub gives in pages. */
async function jobsOf(
  project: Project,
  programs: Programs,
  run: number,
  attempt: number,
): Promise<Job[]> {
  const all: Job[] = [];
  for (let page = 1; ; page++) {
    const path = `actions/runs/${run}/attempts/${attempt}/jobs?per_page=100&page=${page}`;
    const { jobs } = await ask(project, programs, path, Jobs);
    all.push(...jobs);
    if (jobs.length < 100) return all;
  }
}

const Annotations = z.array(z.object({ message: z.string().nullable() }));

/** Whether the review check failed because of what the reviewer found. Sweap's check says so. */
async function wantsChanges(project: Project, programs: Programs, job: number): Promise<boolean> {
  const says = await ask(project, programs, `check-runs/${job}/annotations`, Annotations);
  return says.some(({ message }) => message?.startsWith("Reviewer verdict is needs-work"));
}

/** Reads from GitHub. The clone's address tells `gh` which project. */
async function ask<T>(
  project: Project,
  programs: Programs,
  path: string,
  shape: z.ZodType<T>,
): Promise<T> {
  const args = ["api", `repos/{owner}/{repo}/${path}`];
  const login = await logIn(project, programs);
  const { status, stdout, stderr } = await runIn(project, programs.gh, args, login);
  if (status !== 0) throw new Error(`gh api ${path}: ${stderr.trim() || status}`);
  return shape.parse(JSON.parse(stdout));
}
