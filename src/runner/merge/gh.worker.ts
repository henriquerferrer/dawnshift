// Stands in for `gh`. It answers from the file that its first argument names (see fixture.ts), and
// adds what it was asked to the log beside that.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import type { GitHub } from "./fixture.ts";

const [file, ...args] = process.argv.slice(2) as [string, ...string[]];
appendFileSync(`${file}.log`, `${JSON.stringify(args)}\n`);
const github: GitHub = JSON.parse(readFileSync(file, "utf8"));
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
await wait(github.slow);
while (command !== "auth token" && existsSync(`${file}.hold`)) await wait(10);
if (github.down) refuse("gh: HTTP 502");
else if (command === "auth token") {
  if (process.env.HOME === "/var/empty") refuse("no oauth token found for github.com");
  else say("the-login");
} else if (process.env.GH_TOKEN !== "the-login") refuse("gh: To use GitHub CLI, run gh auth login");
else if (command === "pr view") {
  const { checks, ...pr } = github.pr;
  const statusCheckRollup = checks.map((check) => {
    return { ...check, __typename: "CheckRun", status: "COMPLETED" };
  });
  say({ ...pr, statusCheckRollup, mergeCommit: { oid: "" }, commits: [] });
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
  const workflow = args[args.indexOf("--workflow") + 1] as string;
  const conclusion = github.onMain[workflow] ?? "success";
  say([{ status: "completed", conclusion, headSha: "", databaseId: 1 }]);
} else if (command === "run rerun") {
  const run = github.runs.find(({ id }) => id === Number(args.at(-1)));
  if (run && github.refusesRerun.includes(run.path)) refuse("gh: HTTP 502");
  else if (run) {
    Object.assign(run, { run_attempt: run.run_attempt + 1 }, github.afterRerun);
    save();
  }
} else if (args[0] === "api") {
  const { pathname, searchParams } = new URL(
    args.find((arg) => arg.startsWith("repos/")) ?? "",
    "gh:/",
  );
  const path = pathname.split("/").slice(4).join("/");
  const [, id, attempt] =
    /^(?:actions\/runs|check-runs)\/(\d+)(?:\/attempts\/(\d+))?/.exec(path) ?? [];
  if (path.startsWith("compare/")) {
    if (args.includes("--jq")) say(github.behind);
    else say({ behind_by: github.behind, base_commit: { sha: "ba5e", commit: { message: "" } } });
  } else if (path === "actions/workflows") {
    say({ workflows: Object.keys(github.workflows).map((path) => ({ path, state: "active" })) });
  } else if (path === "contents/.github/workflows") {
    say(Object.keys(github.workflows).map((path) => ({ type: "file", path })));
  } else if (path.startsWith("contents/")) {
    say(github.workflows[path.slice("contents/".length)] ?? "");
  } else if (path === "actions/runs") {
    const runs = github.runs.filter(({ head_sha }) => head_sha === searchParams.get("head_sha"));
    say({ total_count: runs.length, workflow_runs: runs });
  } else if (path.endsWith("/jobs")) {
    const run = github.runs.find((run) => run.id === Number(id));
    const all = run?.run_attempt === Number(attempt) ? run.jobs : [];
    const size = Number(searchParams.get("per_page") ?? 30);
    const page = Number(searchParams.get("page") ?? 1);
    const jobs = all.slice((page - 1) * size, page * size);
    say({
      total_count: all.length,
      jobs: jobs.map(({ id, name, conclusion }) => ({ id, name, conclusion })),
    });
  } else if (path.endsWith("/annotations")) {
    const job = github.runs.flatMap(({ jobs }) => jobs).find((job) => job.id === Number(id));
    say((job?.says ?? []).map((message) => ({ annotation_level: "failure", message })));
  } else refuse(`gh: Not Found (HTTP 404) ${basename(path)}`);
} else refuse(`the stand-in for gh does not know ${args.join(" ")}`);
