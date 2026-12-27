import { readFile } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import type { Feature } from "../../core/contract.ts";
import { git, runIn, withFreshCheckout } from "./checkout.ts";
import type { Project } from "./project.ts";

/** Dawnshift's own copies of sweap's scripts. The project may have others, which are never run. */
const HOOKS = fileURLToPath(new URL("../../../vendor/sweap/hooks/", import.meta.url));
const LINTS_AT_ONCE = 8;

type Item = { id: string; path: string; isLink: boolean; body: string; keys: Map<string, string> };

/** The features on the project's default branch as it is now, in the order sweap takes them. */
export function listFeatures(project: Project): Promise<Feature[]> {
  return withFreshCheckout(project, async () => {
    const items = await readItems(project, await backlogDir(project));
    items.sort(compare);
    const obstacle = await findObstacle(project, items);
    const malformed = await lint(project, items);
    return items.map((item) => {
      const isDone = item.keys.get("status") === "done" && !malformed.has(item);
      const reason = isDone
        ? null
        : (obstacle ?? malformed.get(item) ?? ownReason(item) ?? waitsFor(item, items));
      const group = isDone ? "done" : reason === null ? "ready" : "not_ready";
      const { id, body } = item;
      return { id, title: item.keys.get("title") || id, group, reason, body };
    });
  });
}

/**
 * The folder of the project's item files, such as `roadmap/`. Belongs in `withFreshCheckout`. Reads
 * the setting the way audit-gate.sh does, which has to look in the same folder.
 */
export async function backlogDir({ checkout }: Project): Promise<string> {
  let config = "";
  try {
    config = await readFile(join(checkout, "CLAUDE.md"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const line = /^backlog\.dir:(.*)$/m.exec(config)?.[1] ?? "";
  const dir =
    line
      .trim()
      .replace(/\s#.*$/, "")
      .trim() || "roadmap/";
  if (isAbsolute(dir) || normalize(dir).split("/")[0] === "..") {
    throw new Error(`backlog.dir is ${dir}, which is not in the project`);
  }
  return dir.endsWith("/") ? dir : `${dir}/`;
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
    const [, mode, type, id] = /^(\d+) (\w+) \w+\t(.*\..*)\.md$/s.exec(entry) ?? [];
    if (id === undefined || type !== "blob") continue;
    const path = `${dir}${id}.md`;
    const body = await readFile(join(project.checkout, path), "utf8");
    items.push({ id, path, isLink: mode === "120000", body, keys: header(body) });
  }
  return items;
}

/** The keys between the two `---` lines at the top. The first of two equal keys counts, as in sweap. */
function header(text: string): Map<string, string> {
  const keys = new Map<string, string>();
  const [first, ...lines] = text.split(/\r?\n/);
  const end = lines.indexOf("---");
  if (first !== "---" || end === -1) return keys;
  for (const line of lines.slice(0, end)) {
    const [, key, value] = /^([\w-]+):(.*)$/.exec(line) ?? [];
    if (key !== undefined && value !== undefined && !keys.has(key)) keys.set(key, value.trim());
  }
  return keys;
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

/** What keeps the whole project from going on: an audit that is owed, or a hand-off that is not one. */
async function findObstacle(project: Project, items: Item[]): Promise<string | null> {
  // The check unpacks the branch into a folder of its own, where a link would be a link again.
  const link = items.find((item) => item.isLink);
  if (link) return `${link.path} is a link, so its milestone audits cannot be checked`;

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

/** The lint's reasons, for the items that fail it. */
async function lint(project: Project, items: Item[]): Promise<Map<Item, string>> {
  const malformed = new Map<Item, string>();
  const script = join(HOOKS, "roadmap-lint.sh");
  const waiting = items.values();
  const work = async () => {
    for (const item of waiting) {
      const { status, stdout, stderr } = await runIn(project, "/bin/bash", [script, item.path]);
      if (status === 0) continue;
      const reasons = stdout
        .trim()
        .replace(/^FAIL: /gm, "")
        .replaceAll("\n", "; ");
      malformed.set(item, reasons || `roadmap-lint.sh failed: ${stderr.trim() || status}`);
    }
  };
  await Promise.all(Array.from({ length: LINTS_AT_ONCE }, work));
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
    default:
      return null;
  }
}

/** Names what the item depends on and is not done: other items, or whole milestones. */
function waitsFor(item: Item, items: Item[]): string | null {
  const isDone = ({ keys }: Item) => keys.get("status") === "done";
  const list = (item.keys.get("depends_on") ?? "").replace(/^\[|\]$/g, "").split(",");
  const missing = list
    .map((name) => name.trim())
    .filter((name) => {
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
