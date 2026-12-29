// What a run may not change, because it steers the checks, or runs on the owner's computer the next
// time they open the project, or because the owner's disk would mix it up with something else.
import { posix } from "node:path";
import { asOnDisk, git, runIn } from "../projects/checkout.ts";
import { backlogDir, header } from "../projects/features.ts";
import type { Project } from "../projects/project.ts";

/** At any depth, and whether it is a file, a folder or a link. */
const NAMES: ReadonlySet<string> = new Set(
  [
    ".github",
    ".claude",
    ".vscode",
    ".devcontainer",
    ".husky",
    ".envrc",
    ".mcp.json",
    "lefthook.yml",
    ".pre-commit-config.yaml",
    "CLAUDE.md",
    "CLAUDE.local.md",
  ].map(asOnDisk),
);

const FILE = "100644";
const LINK = "120000";

/** A path that differs, with git's word for what is there: `100644` is a plain file. */
type Change = { path: string; before: string | null; after: string | null };

/** What a run's branch changes, from where it last met the default branch. */
export type Diff = {
  /** A moved file is one that went and one that came. */
  changes: readonly Change[];
  /**
   * Where the links lead that have one of the names, or are in such a folder: there, and on the
   * default branch as it is now.
   */
  behindLinks: readonly string[];
  /**
   * The paths that a new one could be mixed up with: those of the run's commit, and of the default
   * branch as it is now without the ones that the run removes.
   */
  there: readonly string[];
  /** The folder of the item files, such as `roadmap/`, or an empty text for the whole project. */
  backlog: string;
  /** The feature's own file, and whether its status, now `done`, is the one line that differs. */
  own: { path: string; onlyStatus: boolean };
};

/** The paths in the diff that only the owner may change. */
export function ownerOnly({ changes, behindLinks, backlog, own }: Diff): string[] {
  const refusedInBacklog = ({ path, before, after }: Change) => {
    // The exact names, because others can be the same files on a Mac.
    if (path === own.path) return before !== after || !own.onlyStatus;
    const note = path.startsWith(`${backlog}discovered/`) && path.endsWith(".md");
    const nested = path.slice(`${backlog}discovered/`.length).includes("/");
    return !note || nested || before !== null || after !== FILE;
  };
  const steers = ({ path }: Change) =>
    isNamed(path) || behindLinks.some((led) => contains(led, path) || contains(path, led));
  const folder = backlog.slice(0, -1);
  // What takes the place of the folder, or of one around it, hides or removes all that is in it.
  const touchesBacklog = ({ path }: Change) =>
    folder === "" || contains(folder, path) || contains(path, folder);
  return changes
    .filter((change) => steers(change) || (touchesBacklog(change) && refusedInBacklog(change)))
    .map(({ path }) => path);
}

/** A path that the run adds, and another that a Mac's disk would mix up with it. */
type MixUp = {
  path: string;
  /** A folder ends in a slash. */
  other: string;
};

/**
 * What the run adds and a Mac would mix up with something else. A place on its disk holds one file
 * or link, or is a folder. A folder written in two ways hides nothing.
 */
export function mixedUp({ changes, there }: Diff): MixUp[] {
  /** By their place on the disk. A submodule counts as a file. */
  const files = new Map<string, Set<string>>();
  const folders = new Map<string, Set<string>>();
  const add = (to: typeof files, place: string, path: string) =>
    to.set(place, (to.get(place) ?? new Set()).add(path));
  for (const path of there) {
    const { place, around } = placesOf(path);
    add(files, place, path);
    for (const folder of around) add(folders, folder.place, `${folder.path}/`);
  }
  return changes
    .filter(({ before, after }) => before === null && after !== null)
    .flatMap(({ path }) => {
      const { place, around } = placesOf(path);
      const others = [
        ...(files.get(place) ?? []),
        ...(folders.get(place) ?? []),
        ...around.flatMap((folder) => [...(files.get(folder.place) ?? [])]),
      ];
      return others.filter((other) => other !== path).map((other) => ({ path, other }));
    });
}

type Place = { path: string; place: string };

/** Where a path is on a Mac's disk, and the folders around it. */
function placesOf(path: string): Place & { around: Place[] } {
  const place = asOnDisk(path);
  const [names, places] = [path.split("/"), place.split("/")];
  const around = names.slice(1).map((_, index) => ({
    path: names.slice(0, index + 1).join("/"),
    place: places.slice(0, index + 1).join("/"),
  }));
  return { path, place, around };
}

const isNamed = (path: string) => path.split("/").some((name) => NAMES.has(asOnDisk(name)));

/** Whether the two are the same, or the second is in the first. */
const contains = (folder: string, path: string) =>
  `${asOnDisk(path)}/`.startsWith(`${asOnDisk(folder)}/`);

/** Compares two commits. Belongs in `withFreshCheckout`. */
export async function readDiff(
  project: Project,
  featureId: string,
  from: string,
  to: string,
): Promise<Diff> {
  // The project's own settings could hide a submodule that moved to another commit.
  const how = ["-r", "-z", "--no-renames", "--ignore-submodules=none"];
  const all = await git(project, "diff-tree", ...how, from, to);
  const fields = all.split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [before, after] = (fields[i] as string).slice(1).split(" ").map(modeOf);
    changes.push({ path: fields[i + 1] as string, before: before ?? null, after: after ?? null });
  }
  const backlog = await backlogIn(project);
  const path = `${backlog}${featureId}.md`;
  const { before, after } = changes.find((change) => change.path === path) ?? {};
  const onlyStatus = Boolean(before && after) && (await isStatusOnly(project, path, from, to));
  // The owner may have made a link since, to a file that the run had changed by then.
  const now = await entriesOf(project, `refs/remotes/origin/${project.defaultBranch}`);
  const behindLinks = [
    ...(await linked(project, await entriesOf(project, from))),
    ...(await linked(project, now)),
  ];
  const removed = new Set(changes.filter(({ after }) => after === null).map(({ path }) => path));
  const there = [
    ...(await entriesOf(project, to)).map(({ path }) => path),
    ...now.map(({ path }) => path).filter((path) => !removed.has(path)),
  ];
  return { changes, behindLinks, there, backlog, own: { path, onlyStatus } };
}

const modeOf = (mode: string) => (mode === "000000" ? null : mode);

/** The folder of the item files as git writes it, which is an empty text for the project itself. */
async function backlogIn(project: Project): Promise<string> {
  const dir = posix.normalize(await backlogDir(project));
  return dir === "./" ? "" : dir;
}

/** The feature's own file, and its status in a commit. Belongs in `withFreshCheckout`. */
export async function statusIn(
  project: Project,
  featureId: string,
  commit: string,
): Promise<{ path: string; status: string | undefined }> {
  const path = `${await backlogIn(project)}${featureId}.md`;
  return { path, status: await readStatus(project, path, commit) };
}

async function readStatus(
  project: Project,
  path: string,
  commit: string,
): Promise<string | undefined> {
  const { status, stdout } = await runIn(project, "git", ["cat-file", "blob", `${commit}:${path}`]);
  return status === 0 ? header(stdout).get("status") : undefined;
}

/** Whether one line of the file differs, and that is the status in its header, which is now `done`. */
async function isStatusOnly(
  project: Project,
  path: string,
  from: string,
  to: string,
): Promise<boolean> {
  // Git compares the bytes. As texts, two different ones that mean nothing would look the same.
  const how = ["--unified=0", "--text", "--no-ext-diff", "--no-textconv", "--no-renames"];
  const args = ["--literal-pathspecs", "diff-tree", "-r", "-p", ...how, from, to, "--", path];
  const { status, stdout, stderr } = await runIn(project, "git", args);
  if (status !== 0) throw new Error(`git diff-tree: ${stderr.trim() || status}`);
  const lines = stdout.split("\n");
  const [place = "", before = "", after = "", ...rest] = lines.slice(
    lines.findIndex((line) => line.startsWith("@@ ")),
  );
  return (
    /^@@ -(\d+) \+\1 @@/.test(place) &&
    before.startsWith("-status:") &&
    /^\+status:[ \t]*done[ \t\r]*$/.test(after) &&
    rest.join("") === "" &&
    // Otherwise the line was not the one that counts.
    (await readStatus(project, path, from)) !== "done" &&
    (await readStatus(project, path, to)) === "done"
  );
}

/** What a commit holds at a path. */
type Entry = { path: string; mode: string; blob: string };

/** The files, links and submodules of a commit. */
async function entriesOf(project: Project, commit: string): Promise<Entry[]> {
  const entries: Entry[] = [];
  for (const entry of (await git(project, "ls-tree", "-r", "-z", commit)).split("\0")) {
    const [, mode, blob, path] = /^(\d+) \w+ (\w+)\t(.*)$/s.exec(entry) ?? [];
    if (mode && blob && path) entries.push({ path, mode, blob });
  }
  return entries;
}

/** Where the links of a commit lead that have one of the names, are in such a folder, or behind one. */
async function linked(project: Project, entries: readonly Entry[]): Promise<string[]> {
  const links = entries.filter(({ mode }) => mode === LINK);
  const found = new Set<string>();
  /** Where they end, without the links on the way. */
  const ends: string[] = [];
  const followed = new Set<Entry>();
  for (;;) {
    const next = links.find(
      (link) =>
        !followed.has(link) && (isNamed(link.path) || ends.some((end) => contains(end, link.path))),
    );
    if (!next) return [...found];
    followed.add(next);
    const { way, end } = await follow(project, links, next.path);
    for (const path of way) found.add(path);
    // One that leads to a folder around itself would close that whole folder to the run.
    if (end === null || contains(end, next.path)) continue;
    found.add(end);
    ends.push(end);
  }
}

/** As many as Linux follows. More are a circle. */
const MOST_LINKS = 40;

/** The links on the way from a path, and where it ends, or null when that is not in the project. */
async function follow(
  project: Project,
  links: readonly Entry[],
  path: string,
): Promise<{ way: string[]; end: string | null }> {
  const way: string[] = [];
  const rest = path.split("/");
  const at: string[] = [];
  while (rest.length > 0) {
    const name = rest.shift() as string;
    if (name === "" || name === ".") continue;
    if (name === "..") {
      if (at.pop() === undefined) return { way, end: null };
      continue;
    }
    at.push(name);
    const here = asOnDisk(at.join("/"));
    const link = links.find((link) => asOnDisk(link.path) === here);
    if (!link) continue;
    way.push(link.path);
    const target = await git(project, "cat-file", "blob", link.blob);
    if (target.startsWith("/") || way.length === MOST_LINKS) return { way, end: null };
    at.pop();
    rest.unshift(...target.split("/"));
  }
  return { way, end: at.join("/") || null };
}
