// Stands in for `gh`. It answers from the file that its first argument names (see fixture.ts), and
// adds what it was asked to the log beside that.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { type GitHub, OWN, type Pull } from "./fixture.ts";

const [file, ...args] = process.argv.slice(2) as [string, ...string[]];
appendFileSync(`${file}.log`, `${JSON.stringify(args)}\n`);
const read = (): GitHub => JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(github));

const say = (value: unknown) => {
  console.log(typeof value === "string" ? value : JSON.stringify(value));
};
const refuse = (reason: string) => {
  console.error(reason);
  process.exitCode = 1;
};

const command = args.slice(0, 2).join(" ");
const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));
await wait(read().slow);
/** The file for this says which questions have to wait: those with that text in them. */
const isHeld = () => {
  try {
    return args.join(" ").includes(readFileSync(`${file}.hold`, "utf8"));
  } catch (error) {
    // The test can take the file away at any moment, so to look for it first is not enough.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
};
while (command !== "auth token" && isHeld()) await wait(10);
const github = read();

/** Git in the project's own repository. */
function git(...given: string[]): string {
  const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const who = ["-c", "user.name=GitHub", "-c", "user.email=github@example.com"];
  const cwd = github.origin ?? "/nowhere";
  return execFileSync("git", [...who, ...given], { cwd, env, encoding: "utf8" }).trim();
}
const commitOf = ({ sha, head }: Pull) => sha ?? git("rev-parse", `refs/heads/${head.ref}`);
const after = (name: string) => args[args.indexOf(name) + 1] ?? "";
const viewed = github.pulls?.find(({ number }) => `${number}` === args[2]);

const isRefused = github.refuses !== undefined && args.join(" ").includes(github.refuses);
if (github.down || isRefused) refuse("gh: HTTP 502");
else if (command === "auth token") {
  // With the owner's home folder, the script that starts this has the login.
  refuse("no oauth token found for github.com");
} else if (process.env.GH_TOKEN !== "the-login") refuse("gh: To use GitHub CLI, run gh auth login");
else if (command === "pr view") {
  const { checks, ...pr } = github.pr;
  const statusCheckRollup = checks.map((check) => {
    return { ...check, __typename: "CheckRun", status: "COMPLETED" };
  });
  const own = viewed && {
    state: viewed.merged_at ? "MERGED" : viewed.state.toUpperCase(),
    headRefOid: commitOf(viewed),
    baseRefName: viewed.base,
  };
  say({ ...pr, ...own, statusCheckRollup, mergeCommit: { oid: "" }, commits: [] });
} else if (command === "pr merge" && viewed) {
  const sha = commitOf(viewed);
  if (viewed.state !== "open") refuse("gh: the pull request is closed");
  else if (after("--match-head-commit") !== sha) refuse("gh: the head was modified");
  else {
    const checkedOut = git("rev-parse", "--abbrev-ref", "HEAD");
    if (viewed.base !== checkedOut) git("checkout", "--quiet", viewed.base);
    git("merge", "--quiet", "--squash", sha);
    git("commit", "--quiet", "--message", `${viewed.title} (#${viewed.number})`);
    if (viewed.base !== checkedOut) git("checkout", "--quiet", checkedOut);
    Object.assign(viewed, { sha, state: "closed", merged_at: new Date().toISOString() });
    save();
    say("Merged");
  }
} else if (command === "pr merge") {
  github.pr.state = "MERGED";
  save();
  const [repository, branch] = github.lands ?? [];
  if (repository && branch) {
    execFileSync("git", ["merge", "--quiet", "--ff-only", branch], { cwd: repository });
  }
  say("Merged");
} else if (command === "pr list") say("");
else if (command === "run list") {
  const conclusion = github.onMain[after("--workflow")] ?? "success";
  say([{ status: "completed", conclusion, headSha: "", databaseId: 1 }]);
} else if (command === "run rerun") {
  const run = github.runs.find(({ id }) => id === Number(args.at(-1)));
  if (run && github.refusesRerun.includes(run.path)) refuse("gh: HTTP 502");
  else if (run) {
    Object.assign(run, { run_attempt: run.run_attempt + 1 }, github.afterRerun);
    save();
  }
} else if (args[0] === "api") api();
else refuse(`the stand-in for gh does not know ${args.join(" ")}`);

/** A user of GitHub, as far as Dawnshift looks. */
function userOf(login: string): { login: string; id: number } {
  return { login, id: login === "owner" ? 1 : 2 };
}

function api(): void {
  if (args[1] === "user") {
    say(userOf("owner"));
    return;
  }
  const { pathname, searchParams } = new URL(
    args.find((arg) => arg.startsWith("repos/")) ?? "",
    "gh:/",
  );
  const path = pathname.split("/").slice(4).join("/");
  const inPages = <T>(all: T[]): T[] => {
    const size = Number(searchParams.get("per_page") ?? 30);
    const page = Number(searchParams.get("page") ?? 1);
    return all.slice((page - 1) * size, page * size);
  };
  const [, id, attempt] =
    /^(?:actions\/runs|check-runs|actions\/jobs)\/(\d+)(?:\/attempts\/(\d+))?/.exec(path) ?? [];
  if (path === "") say({ id: OWN, permissions: { pull: true, push: !github.readOnly } });
  else if (/^(pulls|issues)\b/.test(path)) aboutPulls(path, searchParams, inPages);
  else if (path === "activity") say(activityOf(searchParams.get("ref") ?? ""));
  else if (path.startsWith("compare/")) {
    const [base = "", head = ""] = path.slice("compare/".length).split("...");
    const behind = github.origin
      ? Number(git("rev-list", "--count", `${head}..${base}`))
      : github.behind;
    const sha = github.origin ? git("rev-parse", base) : "ba5e";
    if (args.includes("--jq")) say(behind);
    else say({ behind_by: behind, base_commit: { sha, commit: { message: "" } } });
  } else if (path === "actions/workflows") {
    say({ workflows: Object.keys(github.workflows).map((path) => ({ path, state: "active" })) });
  } else if (path === "contents/.github/workflows") {
    say(Object.keys(github.workflows).map((path) => ({ type: "file", path })));
  } else if (path.startsWith("contents/")) {
    say(github.workflows[path.slice("contents/".length)] ?? "");
  } else if (path === "actions/runs") {
    const head = searchParams.get("head_sha") ?? "";
    // A star stands for whatever commit is asked about.
    const runs = github.runs
      .filter(({ head_sha }) => head_sha === head || head_sha === "*")
      .map((run) => ({ ...run, head_sha: head }));
    say({ total_count: runs.length, workflow_runs: runs });
  } else if (path.endsWith("/jobs")) {
    const run = github.runs.find((run) => run.id === Number(id));
    const all = run?.run_attempt === Number(attempt) ? run.jobs : [];
    const jobs = inPages(all).map(({ id, name, conclusion }) => ({ id, name, conclusion }));
    say({ total_count: all.length, jobs });
  } else if (path.endsWith("/annotations")) {
    const job = github.runs.flatMap(({ jobs }) => jobs).find((job) => job.id === Number(id));
    say((job?.says ?? []).map((message) => ({ annotation_level: "failure", message })));
  } else if (/^actions\/jobs\/\d+\/logs$/.test(path)) {
    // As gh 2.105 does, whatever is in the log.
    if (args.includes("--allow-escape-sequences")) say(github.logs[`${id}`] ?? "");
    else refuse("the response contains terminal escape sequences");
  } else if (/^actions\/jobs\/\d+$/.test(path)) {
    const run = github.runs.find(({ jobs }) => jobs.some((job) => job.id === Number(id)));
    say({ id: Number(id), run_id: run?.id });
  } else if (/^actions\/runs\/\d+$/.test(path)) {
    const from = github.runs.find((run) => run.id === Number(id))?.from ?? OWN;
    say({ id: Number(id), head_repository: { id: from }, repository: { id: OWN } });
  } else refuse(`gh: Not Found (HTTP 404) ${basename(path)}`);
}

/** The times at which a branch came to each of its commits, the last one first. */
function activityOf(ref: string): unknown[] {
  const log = git("log", "--walk-reflogs", "--format=%H %gd", "--date=unix", ref);
  return log.split("\n").map((line) => {
    const [, after, at] = /^(\w+) .*@\{(\d+)\}$/.exec(line) ?? [];
    const timestamp = new Date(Number(at) * 1000 + github.ahead).toISOString();
    return { ref, after, timestamp, activity_type: "push" };
  });
}

function aboutPulls(path: string, search: URLSearchParams, inPages: <T>(all: T[]) => T[]): void {
  const all = github.pulls ?? [];
  const method = args.includes("--method") ? after("--method") : "GET";
  const fields = Object.fromEntries(
    args
      .filter((_, index) => args[index - 1] === "-f")
      .map((field) => [field.split("=")[0], field.slice(field.indexOf("=") + 1)]),
  );
  const shown = (pull: Pull) => ({
    number: pull.number,
    state: pull.state,
    merged_at: pull.merged_at,
    user: userOf(pull.by),
    head: {
      ref: pull.head.ref,
      sha: commitOf(pull),
      repo: pull.head.repo === null ? null : { id: pull.head.repo },
    },
    base: { ref: pull.base, repo: { id: OWN } },
  });
  const [, kind, number, surface] = /^(pulls|issues)(?:\/(\d+)(?:\/(\w+))?)?$/.exec(path) ?? [];
  const pull = all.find((pull) => `${pull.number}` === number);

  if (number && !pull) refuse("gh: Not Found (HTTP 404)");
  else if (!pull && method === "GET") {
    const [owner, ref] = (search.get("head") ?? "").split(":");
    const state = search.get("state") ?? "open";
    const found = all.filter(
      (pull) =>
        (state === "all" || pull.state === state) &&
        (!owner || pull.head.owner === owner) &&
        (!ref || pull.head.ref === ref),
    );
    // The newest first, as GitHub does.
    say(inPages(found.sort((a, b) => b.number - a.number)).map(shown));
  } else if (!pull) {
    const { title = "", head: ref = "", base = "" } = fields;
    const isSame = (pull: Pull) =>
      pull.head.repo === OWN && pull.head.ref === ref && pull.base === base;
    if (all.some((pull) => pull.state === "open" && isSame(pull))) {
      refuse("gh: A pull request already exists (HTTP 422)");
      return;
    }
    const opened: Pull = {
      number: 1 + Math.max(0, ...all.map(({ number }) => number)),
      ...{ state: "open", merged_at: null, title, by: "owner", base, said: [] },
      head: { ref, owner: "{owner}", repo: OWN },
    };
    github.pulls = [...all, opened];
    save();
    say(shown(opened));
  } else if (method === "PATCH") {
    // One that has merged stays so.
    if (!pull.merged_at) Object.assign(pull, { sha: commitOf(pull), state: fields.state });
    save();
    say(shown(pull));
  } else if (method === "POST") {
    const at = new Date(Date.now() + github.ahead).toISOString();
    pull.said.push({ as: "comment", by: "owner", at, body: fields.body ?? "" });
    save();
    say({});
  } else {
    const as = surface === "reviews" ? "review" : kind === "pulls" ? "line" : "comment";
    const said = inPages(pull.said.filter((said) => said.as === as));
    say(
      said.map(({ by, at, body }) => ({
        user: by ? { login: by } : null,
        body,
        ...(as === "review" ? { submitted_at: at } : { created_at: at }),
        ...(as === "line" && { path: "src/a.ts", line: 3 }),
      })),
    );
  }
}
