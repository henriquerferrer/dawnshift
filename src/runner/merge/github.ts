// What Dawnshift reads from GitHub and does there, with the login of the owner.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";
import { z } from "zod";
import type { Run } from "../../core/runs.ts";
import { environment, runIn, TIME_LIMIT } from "../projects/checkout.ts";
import type { Project } from "../projects/project.ts";
import { branchOf } from "../workspace/folders.ts";

const start = promisify(execFile);

/** The programs to run, and what the driver finds in its environment besides the login. */
export type Programs = { hooks: string; gh: string; env: Record<string, string> };

export const PROGRAMS: Programs = {
  hooks: fileURLToPath(new URL("../../../vendor/sweap/hooks/", import.meta.url)),
  gh: "gh",
  env: {},
};

/**
 * The owner's login for GitHub, for programs that work in the clone. They get it without the
 * owner's home folder, whose settings could have git run something of the project.
 */
export async function logIn(project: Project, { gh }: Programs): Promise<Record<string, string>> {
  const env = { ...process.env, PATH: environment(project).PATH };
  const { stdout } = await start(gh, ["auth", "token"], { env, timeout: TIME_LIMIT });
  return { HOME: "/var/empty", GH_TOKEN: stdout.trim() };
}

/** Runs `gh api`. */
async function api(project: Project, programs: Programs, ...args: string[]): Promise<string> {
  const login = await logIn(project, programs);
  const { status, stdout, stderr } = await runIn(project, programs.gh, ["api", ...args], login);
  if (status !== 0) throw new Error(`gh api ${args.at(-1)}: ${stderr.trim() || status}`);
  return stdout;
}

/** Runs `gh api` on something of the project. The clone's address tells `gh` which project. */
const call = (project: Project, programs: Programs, path: string, ...how: string[]) =>
  api(project, programs, ...how, `repos/{owner}/{repo}/${path}`);

/** Reads from GitHub. */
export async function ask<T>(
  project: Project,
  programs: Programs,
  path: string,
  shape: z.ZodType<T>,
): Promise<T> {
  return shape.parse(JSON.parse(await call(project, programs, path)));
}

/** Changes something on GitHub. */
async function send<T>(
  project: Project,
  programs: Programs,
  method: "POST" | "PATCH",
  path: string,
  fields: Record<string, string>,
  shape: z.ZodType<T>,
): Promise<T> {
  // `-f` takes each value as the text it is.
  const given = Object.entries(fields).flatMap(([name, value]) => ["-f", `${name}=${value}`]);
  const said = await call(project, programs, path, "--method", method, ...given);
  return shape.parse(JSON.parse(said));
}

const Access = z.object({ permissions: z.object({ push: z.boolean() }) });

/** Whether the account that Dawnshift works with may push to the project. */
export async function mayPush(project: Project, programs: Programs): Promise<boolean> {
  const said = await api(project, programs, "repos/{owner}/{repo}");
  return Access.parse(JSON.parse(said)).permissions.push;
}

const PAGE = 100;

/** Reads a list, which GitHub gives in pages. */
async function askAll<T>(
  project: Project,
  programs: Programs,
  path: string,
  shape: z.ZodType<T>,
): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const query = `${path}${path.includes("?") ? "&" : "?"}per_page=${PAGE}&page=${page}`;
    const found = await ask(project, programs, query, z.array(shape));
    all.push(...found);
    if (found.length < PAGE) return all;
  }
}

const Pull = z.object({
  number: z.int(),
  state: z.enum(["open", "closed"]),
  merged_at: z.string().nullable(),
  user: z.object({ id: z.int() }).nullable(),
  head: z.object({
    ref: z.string(),
    sha: z.string(),
    /** Null when the repository is gone. */
    repo: z.object({ id: z.int() }).nullable(),
  }),
  base: z.object({ ref: z.string(), repo: z.object({ id: z.int() }) }),
});
const User = z.object({ id: z.int() });

export type OwnPr = {
  number: number;
  state: "open" | "closed" | "merged";
  /** The commit that GitHub shows for it. Right after a push, that can still be the one before. */
  head: string;
};

const stateOf = ({ merged_at, state }: z.infer<typeof Pull>) => (merged_at ? "merged" : state);
const ORDER = ["merged", "open", "closed"];

/**
 * The pull requests from the run's branch in the project's own repository, by who opened them. Anyone
 * can open one from a copy of the project with the same branch name, and those are left out. On a
 * public project anyone can also open one from the run's own branch, into any other branch.
 */
async function pullsOf(project: Project, programs: Programs, run: Run) {
  const branch = branchOf(run);
  const path = `pulls?state=all&head={owner}:${branch}`;
  const pulls = (await askAll(project, programs, path, Pull)).filter(
    ({ head, base }) => head.ref === branch && head.repo?.id === base.repo.id,
  );
  const me = User.parse(JSON.parse(await api(project, programs, "user")));
  const isMine = ({ user }: z.infer<typeof Pull>) => user?.id === me.id;
  return { mine: pulls.filter(isMine), others: pulls.filter((pull) => !isMine(pull)) };
}

/**
 * The run's own pull request. It is the one place where Dawnshift looks for that. It counts only when
 * the account that Dawnshift works with opened it, from the run's branch in the project's own
 * repository into the default branch: the driver merges into whatever branch it names.
 */
export async function findOwnPr(
  project: Project,
  programs: Programs,
  run: Run,
): Promise<OwnPr | undefined> {
  const { mine } = await pullsOf(project, programs, run);
  const own = mine.filter(({ base }) => base.ref === project.defaultBranch);
  // Somebody may have closed the first and opened another from the same branch.
  const [pull] = own.sort((a, b) => ORDER.indexOf(stateOf(a)) - ORDER.indexOf(stateOf(b)));
  return pull && { number: pull.number, state: stateOf(pull), head: pull.head.sha };
}

/** A pull request that somebody else opened from the run's own branch. */
export type OthersPr = {
  number: number;
  /** Whether GitHub refuses to open the run's own beside it. */
  isInTheWay: boolean;
};

export async function findOthersPrs(
  project: Project,
  programs: Programs,
  run: Run,
): Promise<OthersPr[]> {
  const { others } = await pullsOf(project, programs, run);
  return others.map(({ number, state, base }) => {
    return { number, isInTheWay: state === "open" && base.ref === project.defaultBranch };
  });
}

/** GitHub allows no longer title. */
const LONGEST_TITLE = 256;

/**
 * Opens the run's pull request, and returns its number. GitHub refuses a second open one between the
 * same two branches, whoever opened the first.
 */
export async function openPr(project: Project, programs: Programs, run: Run): Promise<number> {
  const { feature_id: id, feature_title: title } = run;
  const fields = {
    title: `${id}: ${title}`.slice(0, LONGEST_TITLE),
    head: branchOf(run),
    base: project.defaultBranch,
    body: `Dawnshift built the feature ${id}, and merges this once its checks pass.`,
  };
  const { number } = await send(project, programs, "POST", "pulls", fields, Pull);
  return number;
}

const CLOSED = "The run was stopped, so Dawnshift leaves this closed. The branch stays as it is.";

/**
 * Closes a pull request with a comment, and can be called again to do what is left of that. Returns
 * whether it has merged instead.
 */
export async function closePr(
  project: Project,
  programs: Programs,
  number: number,
): Promise<boolean> {
  const closed = { state: "closed" };
  const pull = await send(project, programs, "PATCH", `pulls/${number}`, closed, Pull);
  if (stateOf(pull) === "merged") return true;
  const comments = `issues/${number}/comments`;
  const said = await askAll(project, programs, comments, z.object({ body: z.string().nullable() }));
  if (said.some(({ body }) => body === CLOSED)) return false;
  await send(project, programs, "POST", comments, { body: CLOSED }, z.unknown());
  return false;
}

const Activity = z.array(z.object({ after: z.string(), timestamp: z.string() }));

/** When the branch came to that commit, by GitHub's clock, or undefined when it does not say yet. */
export async function pushedAt(
  project: Project,
  programs: Programs,
  branch: string,
  commit: string,
): Promise<number | undefined> {
  const path = `activity?ref=refs/heads/${branch}&per_page=${PAGE}`;
  const [last] = (await ask(project, programs, path, Activity)).filter(
    ({ after }) => after === commit,
  );
  return last && Date.parse(last.timestamp);
}

const REVIEWER = "claude[bot]";
const author = { user: z.object({ login: z.string() }).nullable(), body: z.string().nullable() };
const Written = z.object({ ...author, created_at: z.string() });
const AtALine = Written.extend({ path: z.string(), line: z.int().nullish() });
const Reviewed = z.object({ ...author, submitted_at: z.string().nullish() });

/**
 * What the review bot wrote about a pull request since that time of GitHub's clock, oldest first.
 * The project is public, so nobody else's words are given to an agent.
 */
export async function reviewsSince(
  project: Project,
  programs: Programs,
  number: number,
  time: number,
): Promise<string[]> {
  const comments = await askAll(project, programs, `issues/${number}/comments`, Written);
  const reviews = await askAll(project, programs, `pulls/${number}/reviews`, Reviewed);
  const lines = await askAll(project, programs, `pulls/${number}/comments`, AtALine);
  return [
    ...comments.map((said) => ({ ...said, at: said.created_at })),
    ...reviews.map((said) => ({ ...said, at: said.submitted_at ?? "" })),
    ...lines.map((said) => ({
      ...said,
      at: said.created_at,
      body: `${said.path}:${said.line ?? "?"}: ${said.body}`,
    })),
  ]
    .filter(({ user, body }) => user?.login === REVIEWER && body?.trim())
    .map(({ at, body }) => ({ at: Date.parse(at), body: body as string }))
    .filter(({ at }) => at > time)
    .sort((a, b) => a.at - b.at)
    .map(({ body }) => body);
}

const Job = z.object({ run_id: z.int() });
const Origin = z.object({
  head_repository: z.object({ id: z.int() }).nullable(),
  repository: z.object({ id: z.int() }),
});
const LONGEST_LOG = 20_000;

/**
 * The end of what a failed job printed, up to its last error. Undefined for a job that ran for a
 * copy of the project: a stranger can have the same commit in one, and words of theirs in the log.
 * They can also be in the log of a job that ran for a pull request of `findOthersPrs`.
 */
export async function logOf(
  project: Project,
  programs: Programs,
  job: number,
): Promise<string | undefined> {
  const { run_id } = await ask(project, programs, `actions/jobs/${job}`, Job);
  const run = await ask(project, programs, `actions/runs/${run_id}`, Origin);
  if (run.head_repository?.id !== run.repository.id) return undefined;
  // Without this, `gh` gives no log that has colours in it.
  const text = await call(
    project,
    programs,
    `actions/jobs/${job}/logs`,
    "--allow-escape-sequences",
  );
  const lines = stripVTControlCharacters(text)
    .split(/\r?\n/)
    .map((line) => line.replace(/^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""));
  // After the error come the steps that tidy up.
  const error = lines.findLastIndex((line) => line.startsWith("##[error]"));
  const upTo = error === -1 ? lines : lines.slice(0, error + 1);
  return upTo.join("\n").trim().slice(-LONGEST_LOG);
}
