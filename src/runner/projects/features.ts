import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Feature } from "../../core/contract.ts";
import { git, runIn, withFreshCheckout } from "./checkout.ts";
import type { Project } from "./project.ts";

/** Dawnshift's own copies of sweap's scripts. The project may have others, which are never run. */
const HOOKS = fileURLToPath(new URL("../../../vendor/sweap/hooks/", import.meta.url));
const LINTS_AT_ONCE = 8;

/**
 * Prints the folder audit-gate.sh works on, by running that script's own line that reads settings.
 * Another way to read it could find another folder, and the checks here would be on the wrong one.
 */
const PRINT_BACKLOG_DIR = `
eval "$(grep '^cfg_get()' "$1")"
dir="$(cfg_get 'backlog\\.dir')" && printf %s "\${dir:-roadmap/}"
`;

type Item = { id: string; path: string; isLink: boolean; body: string; keys: Map<string, string> };

/** The features on the project's default branch as it is now, in the order sweap takes them. */
export function listFeatures(project: Project): Promise<Feature[]> {
  return withFreshCheckout(project, async () => {
    const dir = await backlogDir(project);
    const items = await readItems(project, dir);
    items.sort(compare);
    const strays = await findStrays(project, dir);
    const obstacle = await findObstacle(project, items, strays);
    const malformed = await lint(project, items, strays);
    const isDone = (item: Item) => item.keys.get("status") === "done" && !malformed.has(item);
    return items.map((item) => {
      const reason = isDone(item)
        ? null
        : (obstacle ?? malformed.get(item) ?? ownReason(item) ?? waitsFor(item, items, isDone));
      const group = isDone(item) ? "done" : reason === null ? "ready" : "not_ready";
      const { id, body } = item;
      return { id, title: item.keys.get("title") || id, group, reason, body };
    });
  });
}

/** The folder of the project's item files, such as `roadmap/`. Belongs in `withFreshCheckout`. */
export async function backlogDir(project: Project): Promise<string> {
  const args = ["-c", PRINT_BACKLOG_DIR, "bash", join(HOOKS, "audit-gate.sh")];
  const { status, stdout: dir, stderr } = await runIn(project, "/bin/bash", args);
  if (status !== 0) throw new Error(`cannot read backlog.dir: ${stderr.trim() || status}`);
  if (isAbsolute(dir) || normalize(dir).split("/")[0] === "..") {
    throw new Error(`backlog.dir is ${dir}, which is not in the project`);
  }
  // Bytes that are not text would name another folder here than in the script, and the script's
  // programs would take a dash for an option.
  if (dir.includes("\ufffd") || dir.startsWith("-")) {
    throw new Error(`backlog.dir is ${dir}, which cannot be read safely`);
  }
  return dir.endsWith("/") ? dir : `${dir}/`;
}

/** The text of a feature's own file as `listFeatures` gives it. Belongs in `withFreshCheckout`. */
export async function readFeature(
  project: Project,
  id: string,
): Promise<{ path: string; body: string | undefined }> {
  const path = `${await backlogDir(project)}${id}.md`;
  // Without the file this prints nothing, also when its folder went with it.
  const entry = await git(project, "ls-tree", "-z", "HEAD", "--", path);
  const isFile = /^\d+ blob /.test(entry);
  return { path, body: isFile ? await readFile(join(project.checkout, path), "utf8") : undefined };
}

async function readItems(project: Project, dir: string): Promise<Item[]> {
  let listing: string;
  try {
    listing = await git(project, "ls-tree", "-z", `HEAD:${dir.slice(0, -1)}`);
  } catch (error) {
    throw new Error(`the project has no folder ${dir}`, { cause: error });
  }
  const items: Item[] = [];
  for (const entry of listing.split("\0")) {
    // Hidden files are left out, as in sweap.
    const [, mode, type, id] = /^(\d+) (\w+) \w+\t([^.].*\..*)\.md$/s.exec(entry) ?? [];
    if (id === undefined || type !== "blob") continue;
    const path = `${dir}${id}.md`;
    const body = await readFile(join(project.checkout, path), "utf8");
    items.push({ id, path, isLink: mode === "120000", body, keys: header(body) });
  }
  return items;
}

/**
 * The keys in the header, read as sweap's scripts read them: what they see and this does not would
 * be missing from the reasons. So a header without an end goes on to the end of the file, and the
 * first of two equal keys counts.
 */
export function header(text: string): Map<string, string> {
  const keys = new Map<string, string>();
  // Some versions of awk drop a zero byte, and others end the line there.
  const [first, ...lines] = text
    .replaceAll("\0", "")
    .split("\n")
    .map((line) => line.replace(/\r$/, ""));
  if (first !== "---") return keys;
  for (const line of lines) {
    if (line === "---") break;
    const [, key, value] = /^([\w-]+):(.*)$/s.exec(line) ?? [];
    if (key !== undefined && value !== undefined && !keys.has(key)) keys.set(key, trim(value));
  }
  return keys;
}

/** Drops the blanks around a text that are blanks to the scripts too, unlike a no-break space. */
function trim(text: string): string {
  // The look behind keeps a long row of blanks inside the text from being tried at each blank.
  return text.replace(/^[ \t\v\f\r]+|(?<![ \t\v\f\r])[ \t\v\f\r]+$/g, "");
}

/** Follow-ups first, then by the numbers in the id, as `compareItems` does in sweap. */
function compare(a: Item, b: Item): number {
  const isFollowUp = (item: Item) => (item.keys.get("followup_of") ? 1 : 0);
  const numbers = ({ id }: Item) => id.split(".").map((part) => Number(/\d+/.exec(part)?.[0] ?? 0));
  const [left, right] = [numbers(a), numbers(b)];
  let order = isFollowUp(b) - isFollowUp(a);
  for (let i = 0; order === 0 && i < Math.max(left.length, right.length); i++) {
    order = (left[i] ?? 0) - (right[i] ?? 0);
  }
  return order || a.id.localeCompare(b.id);
}

/**
 * The files in the folder that name another one by a path with `../` in it. Sweap's scripts would
 * look for that one, or open it, also outside the project.
 */
async function findStrays({ checkout }: Project, dir: string): Promise<string[]> {
  const entries = await readdir(join(checkout, dir), { recursive: true, withFileTypes: true });
  const strays: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    // The scripts drop these characters, which can hide the dots from a search.
    const text = (await readFile(path, "utf8")).replace(/[[\]\0]/g, "");
    if (/(^|\n)(depends_on|disposition|open_at_audit):[^\n]*\.\.\//.test(text)) {
      strays.push(dir + relative(join(checkout, dir), path));
    }
  }
  return strays.sort();
}

/** What keeps the whole project from going on: an audit that is owed, or a hand-off that is not one. */
async function findObstacle(
  project: Project,
  items: Item[],
  strays: string[],
): Promise<string | null> {
  // The check unpacks the branch into a folder of its own, where a link would be a link again.
  const link = items.find((item) => item.isLink);
  if (link) return `${link.path} is a link, so its milestone audits cannot be checked`;
  if (strays[0] !== undefined) return strayReason(strays[0]);

  // The project's branch as it was just fetched, which is also what the folder holds.
  const main = { SWEAP_MAIN_REF: `origin/${project.defaultBranch}` };
  const args = [join(HOOKS, "audit-gate.sh"), "--check"];
  const { status, stdout, stderr } = await runIn(project, "/bin/bash", args, main);
  if (status === 0) return null;
  const failures = stdout.split("\n").filter((line) => line.startsWith("FAIL: "));
  if (failures.some((line) => /^FAIL: (milestone|record) /.test(line))) {
    return "needs its milestone audit first";
  }
  const handOffs = failures.filter((line) => line.startsWith("FAIL: hand-off "));
  if (handOffs.length > 0) return handOffs.join("\n");
  throw new Error(`audit-gate.sh failed: ${failures.join("; ") || stderr.trim() || status}`);
}

function strayReason(path: string): string {
  return `${path} names a file outside its folder, so milestone audits cannot be checked`;
}

/**
 * The lint's reasons, for the items that fail it. It does not run on the strays. When one cannot
 * run, this ends after the others that had started, so that none is left for the next turn.
 */
async function lint(project: Project, items: Item[], strays: string[]): Promise<Map<Item, string>> {
  const malformed = new Map<Item, string>();
  const script = join(HOOKS, "roadmap-lint.sh");
  const queue = [...items];
  const work = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      if (strays.includes(item.path)) {
        malformed.set(item, strayReason(item.path));
        continue;
      }
      const { status, stdout, stderr } = await runIn(project, "/bin/bash", [script, item.path]);
      if (status === 0) continue;
      const reasons = stdout
        .trim()
        .replace(/^FAIL: /gm, "")
        .replaceAll("\n", "; ");
      malformed.set(item, reasons || `roadmap-lint.sh failed: ${stderr.trim() || status}`);
    }
  };
  const workers = Array.from({ length: LINTS_AT_ONCE }, () =>
    work().catch((error) => {
      queue.length = 0;
      throw error;
    }),
  );
  await Promise.allSettled(workers);
  await Promise.all(workers);
  return malformed;
}

function ownReason({ keys }: Item): string | null {
  const text = (key: string) => keys.get(key)?.replace(/^"(.*)"$/, "$1");
  switch (keys.get("status")) {
    case "blocked":
      return `has an open question: ${text("blocked")}`;
    case "attended":
      return `is yours to do: ${text("handoff")}`;
    case "deferred":
      return `was put off: ${text("premise")}`;
    case "dropped":
      return "was dropped";
    case "todo":
      return null;
    default:
      return "has no status that Dawnshift knows";
  }
}

/**
 * Names what the item depends on and is not done: other items, or whole milestones. One that says
 * it is done and fails the lint is not done here either, as the list shows it.
 */
function waitsFor(item: Item, items: Item[], isDone: (item: Item) => boolean): string | null {
  const list = (item.keys.get("depends_on") ?? "").replace(/^\[|\]$/g, "").split(",");
  const missing = list.map(trim).filter((name) => {
    if (name === "") return false;
    const named = items.find(({ id }) => id === name);
    if (named) return !isDone(named);
    // Follow-ups are what a milestone left to do, not a part of it.
    const members = items.filter(
      ({ id, keys }) => id.replace(/\.[^.]*$/, "") === name && !keys.get("followup_of"),
    );
    return members.length === 0 || !members.every(isDone);
  });
  return missing.length > 0 ? `waits for ${missing.join(", ")}` : null;
}
