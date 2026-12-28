import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Feature } from "../../core/contract.ts";
import { environment, inTurn, runIn } from "./checkout.ts";
import { listFeatures } from "./features.ts";
import { auditRecord, Fixture, gitIn, item, put } from "./fixture.ts";

// Sweap's scripts start many small programs, which takes a while on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

// Everything in it still works as it does; a test can make one of its programs fail.
vi.mock("./checkout.ts", { spy: true });

let fixture: Fixture;

beforeEach(() => {
  fixture = new Fixture();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(runIn).mockReset();
  fixture.remove();
});

/** What the list says of each feature, in its order. */
async function list(): Promise<[string, Feature["group"], string | null][]> {
  const features = await listFeatures(fixture.project);
  return features.map(({ id, group, reason }) => [id, group, reason]);
}

test("gives each feature its title and its whole file", async () => {
  const file = item("F1.1", { title: "Send a message" });
  fixture.commit(file);
  expect(await listFeatures(fixture.project)).toEqual([
    {
      id: "F1.1",
      title: "Send a message",
      group: "ready",
      reason: null,
      body: file["roadmap/F1.1.md"],
    },
  ]);
});

test("says why a feature is not ready", async () => {
  fixture.commit({
    ...item("F1.1", { status: "done" }),
    ...item("F1.2", { depends_on: "[F1.1]" }),
    ...item("F1.3", { depends_on: "[F1.1, F1.2, F1.4]" }),
    ...item("F1.4", { status: "blocked", blocked: '"Blue: or green?"' }),
    ...item("F1.5", { status: "attended", handoff: "Buy the domain" }),
    ...item("F1.6", { status: "deferred", premise: "until someone asks" }),
    ...item("F1.7", { status: "dropped" }),
    ...item("F2.1", { depends_on: "[F1]" }),
    ...item("F2.2", { depends_on: "[F9]" }),
  });
  expect(await list()).toEqual([
    ["F1.1", "done", null],
    ["F1.2", "ready", null],
    ["F1.3", "not_ready", "waits for F1.2, F1.4"],
    ["F1.4", "not_ready", "has an open question: Blue: or green?"],
    ["F1.5", "not_ready", "is yours to do: Buy the domain"],
    ["F1.6", "not_ready", "was put off: until someone asks"],
    ["F1.7", "not_ready", "was dropped"],
    ["F2.1", "not_ready", "waits for F1"],
    ["F2.2", "not_ready", "waits for F9"],
  ]);
});

test("sorts follow-ups first, then by number", async () => {
  fixture.commit({
    ...item("F1.10"),
    ...item("F1.9"),
    ...item("F2.1"),
    ...item("F2.3", { followup_of: "F2" }),
    ...item("DS.6"),
    "roadmap/README.md": "not a feature",
    "roadmap/archive/F1.1.md": "not a feature",
  });
  const order = (await list()).map(([id]) => id);
  expect(order).toEqual(["F2.3", "DS.6", "F1.9", "F1.10", "F2.1"]);
});

test("a follow-up that is not done does not hold up what waits for its milestone", async () => {
  const start = fixture.commit(item("F1.1"));
  const end = fixture.commit(item("F1.1", { status: "done" }));
  fixture.commit({
    ...auditRecord("F1", start, end),
    ...item("F1.2", { followup_of: "F1" }),
    ...item("F2.1", { depends_on: "[F1]" }),
  });
  expect(await list()).toContainEqual(["F2.1", "ready", null]);
});

test("gives the lint's reason, and a malformed file does not hide the others", async () => {
  fixture.commit({
    ...item("F1.1"),
    "roadmap/F1.2.md": "nothing here",
    ...item("F1.3", { depends_on: "[F1.8]" }),
    ...item("F1.4", { status: "finished" }),
    "roadmap/F1.5.md": "---\nid: F1.5\ntitle: No spec\nstatus: todo\n---\n",
    ...item("F1.7", { id: "F1.1", title: "A copy" }),
    "roadmap/F1.9.md/file": "a folder with the name of a feature",
  });
  expect(await list()).toEqual([
    ["F1.1", "ready", null],
    [
      "F1.2",
      "not_ready",
      "missing frontmatter (file must start with a --- block); missing id:; missing status:",
    ],
    [
      "F1.3",
      "not_ready",
      "depends_on F1.8: no item file roadmap/F1.8.md and no items under milestone F1.8",
    ],
    ["F1.4", "not_ready", "invalid status: finished (todo|attended|blocked|deferred|done|dropped)"],
    ["F1.5", "not_ready", "missing/empty '## Spec' section; missing/empty '## Acceptance' section"],
    ["F1.7", "not_ready", "id (F1.1) != filename (F1.7)"],
  ]);
});

// The lint passes these: it reads a header without an end up to the end of the file.
test.each(["", "--- \n"])("reads the status in a header that ends with %j", async (end) => {
  const open = (id: string, keys: string) => ({
    [`roadmap/${id}.md`]: `---\nid: ${id}\ntitle: Pick\n${keys}\n${end}\n# ${id}\n`,
  });
  fixture.commit({
    ...open("F1.1", "status: blocked\nblocked: Blue or green?"),
    ...open("F1.2", "status: deferred\npremise: until someone asks"),
    ...open("F1.3", "status: dropped"),
    ...open("F1.4", "status: done"),
    ...open("F1.5", "status: todo"),
    ...item("F1.6", { depends_on: "[F1.1, F1.4]" }),
  });
  expect(await list()).toEqual([
    ["F1.1", "not_ready", "has an open question: Blue or green?"],
    ["F1.2", "not_ready", "was put off: until someone asks"],
    ["F1.3", "not_ready", "was dropped"],
    ["F1.4", "done", null],
    ["F1.5", "not_ready", "missing/empty '## Spec' section; missing/empty '## Acceptance' section"],
    ["F1.6", "not_ready", "waits for F1.1"],
  ]);
});

// The lint passes these too. It takes a carriage return for a blank, and a zero byte can end its line.
test.each([
  ["depends_on: [F1.1]\r\r", "waits for F1.1"],
  ["depends_on: [F1.1,\rF1.1]", "waits for F1.1, F1.1"],
  ["depends_on: [F1.1, F1\u2028]", "waits for F1.1, F1\u2028"],
  ["\0depends_on: [F1.1]", "waits for F1.1"],
  ["status: dropped\r\r", "was dropped"],
])("does not lose the line %j of a header", async (line, reason) => {
  const key = /[\w-]+/.exec(line)?.[0];
  const file = item("F1.2")["roadmap/F1.2.md"] as string;
  const text = file.replace(new RegExp(`^${key}:.*$`, "m"), line);
  fixture.commit({ ...item("F1.1"), "roadmap/F1.2.md": text });
  expect(await list()).toEqual([
    ["F1.1", "ready", null],
    ["F1.2", "not_ready", reason],
  ]);
});

test("a done feature that fails the lint does not count as done for what waits for it", async () => {
  const start = fixture.commit(item("F1.1"));
  const end = fixture.commit(item("F1.1", { status: "done", harm: "bad" }));
  fixture.commit({
    ...auditRecord("F1", start, end),
    ...item("F2.1", { depends_on: "[F1.1]" }),
    ...item("F2.2", { depends_on: "[F1]" }),
    ...item("F2.3", { status: "done\u00a0" }),
    ...item("F2.4", { depends_on: "[F2.3]" }),
  });
  expect(await list()).toEqual([
    ["F1.1", "not_ready", expect.stringContaining("invalid harm: bad")],
    ["F2.1", "not_ready", "waits for F1.1"],
    ["F2.2", "not_ready", "waits for F1"],
    ["F2.3", "not_ready", expect.stringContaining("invalid status: done")],
    ["F2.4", "not_ready", "waits for F2.3"],
  ]);
});

test("a hidden file is not a feature, as in sweap", async () => {
  fixture.commit({
    ...item("F1.1"),
    "roadmap/.template.md": "---\nid:\n---\n",
    "roadmap/.F1.2.md": "nothing here",
  });
  expect(await list()).toEqual([["F1.1", "ready", null]]);
});

test("when a lint cannot run, no other one is left running for the next turn", async () => {
  const ids = Array.from({ length: 30 }, (_, index) => `F1.${index + 1}`);
  fixture.commit(Object.assign({}, ...ids.map((id) => item(id))));
  const { runIn: run } = await vi.importActual<typeof import("./checkout.ts")>("./checkout.ts");
  let running = 0;
  let started = 0;
  vi.mocked(runIn).mockImplementation(async (project, program, args, extra) => {
    if (!args[0]?.endsWith("roadmap-lint.sh")) return run(project, program, args, extra);
    started++;
    if (args[1] === "roadmap/F1.1.md") throw new Error("the lint took too long");
    running++;
    try {
      return await run(project, program, args, extra);
    } finally {
      running--;
    }
  });
  const failed = expect(list()).rejects.toThrow("the lint took too long");
  const next = await inTurn(() => ({ running, started }));
  await failed;
  expect(next.running).toBe(0);
  expect(next.started).toBeLessThan(ids.length);
});

test("after a milestone with a valid audit record, the next one's first feature is ready", async () => {
  const start = fixture.commit(item("F1.1"));
  const end = fixture.commit(item("F1.1", { status: "done" }));
  fixture.commit({
    ...auditRecord("F1", start, end),
    ...item("F2.1", { depends_on: "[F1]" }),
    ...item("F2.2", { depends_on: "[F2.1]" }),
  });
  expect(await list()).toEqual([
    ["F1.1", "done", null],
    ["F2.1", "ready", null],
    ["F2.2", "not_ready", "waits for F2.1"],
  ]);
});

// Sweap asks for the screens' part of an audit only of a record that is not on the branch yet.
test("a record on the default branch may leave out the audit of the screens", async () => {
  const start = fixture.commit(item("F1.1", { "review-dimensions": "[ui]" }));
  const end = fixture.commit(item("F1.1", { status: "done", "review-dimensions": "[ui]" }));
  fixture.commit({ ...auditRecord("F1", start, end), ...item("F2.1") });
  expect(await list()).toContainEqual(["F2.1", "ready", null]);
});

test("with an audit missing or not valid, nothing is ready", async () => {
  const features = { ...item("F2.1"), ...item("F2.2", { depends_on: "[F2.1]" }) };
  const expected = [
    ["F1.1", "done", null],
    ["F2.1", "not_ready", "needs its milestone audit first"],
    ["F2.2", "not_ready", "needs its milestone audit first"],
  ];
  const start = fixture.commit({ ...item("F1.1", { status: "done" }), ...features });
  expect(await list()).toEqual(expected);
  // The record is about a range that ended before the feature was done.
  const before = gitIn(fixture.origin, "rev-parse", "HEAD~1");
  fixture.commit(auditRecord("F1", before, before));
  expect(await list()).toEqual(expected);
  fixture.commit(auditRecord("F1", before, start));
  expect(await list()).toContainEqual(["F2.1", "ready", null]);
});

test("with a hand-off that began as something else, nothing is ready and the reason names it", async () => {
  fixture.commit({ ...item("F1.1"), ...item("F1.2") });
  fixture.commit(item("F1.2", { status: "attended", handoff: "Finish it" }));
  const all = await list();
  expect(all.map(([id, group]) => [id, group])).toEqual([
    ["F1.1", "not_ready"],
    ["F1.2", "not_ready"],
  ]);
  for (const [, , reason] of all) {
    expect(reason).toMatch(/^FAIL: hand-off F1\.2: status: attended was introduced by/);
  }
});

test("reads the folder that the project names", async () => {
  fixture.commit({
    "CLAUDE.md": "backlog.dir:  docs/our plans   # one file each\r\nbacklog.dir: other/\n",
    "docs/our plans/F1.1.md": item("F1.1", { status: "done" })["roadmap/F1.1.md"] as string,
    "docs/our plans/F2.1.md": item("F2.1")["roadmap/F2.1.md"] as string,
    ...item("F7.1"),
  });
  // The debt shows that the audit check read the same folder.
  expect(await list()).toEqual([
    ["F1.1", "done", null],
    ["F2.1", "not_ready", "needs its milestone audit first"],
  ]);
});

test.each(["../outside/", "/tmp/", "a/../../outside", ".."])(
  "refuses the folder %s, which is not in the project",
  async (folder) => {
    put(fixture.root, { "data/checkouts/outside/F1.1.md": "secret" });
    fixture.commit({ "CLAUDE.md": `backlog.dir: ${folder}\n` });
    await expect(list()).rejects.toThrow(`backlog.dir is ${folder}, which is not in the project`);
  },
);

// What JavaScript takes for the start of a line or a blank, and sweap's script does not.
test.each(["\r", "\u2028", "\u2029"])(
  "refuses a folder outside the project after the line break %j, as the audit check reads it",
  async (lineBreak) => {
    // Read from there, the done F9.1 would be a milestone without its audit.
    put(fixture.root, { "outside/F9.1.md": "---\nstatus: done\n---\n" });
    fixture.commit({
      "CLAUDE.md": `x${lineBreak}backlog.dir: roadmap/\nbacklog.dir: ../../../outside/\n`,
      ...item("F2.1"),
    });
    await expect(list()).rejects.toThrow(
      "backlog.dir is ../../../outside/, which is not in the project",
    );
  },
);

test("finds a link in the folder that the audit check reads", async () => {
  put(fixture.root, { "outside/F9.1.md": "---\nstatus: done\n---\n" });
  fixture.commit({
    "CLAUDE.md": "x\rbacklog.dir: roadmap/\nbacklog.dir: other/\n",
    ...item("F2.1"),
    "other/F2.2.md": item("F2.2")["roadmap/F2.2.md"] as string,
  });
  symlinkSync(join(fixture.root, "outside/F9.1.md"), join(fixture.origin, "other/F9.1.md"));
  fixture.commit({});
  const reason = "other/F9.1.md is a link, so its milestone audits cannot be checked";
  expect(await list()).toEqual([
    ["F2.2", "not_ready", reason],
    ["F9.1", "not_ready", reason],
  ]);
});

test("a no-break space in the setting does not hide an audit that is owed", async () => {
  fixture.commit({
    "CLAUDE.md": "backlog.dir: roadmap/\u00a0# one file each\n",
    ...item("F1.1", { status: "done" }),
    ...item("F2.1"),
  });
  await expect(list()).rejects.toThrow("the project has no folder roadmap/\u00a0# one file each/");
});

test("refuses a folder whose name is not text", async () => {
  fixture.commit(item("F2.1"));
  writeFileSync(
    join(fixture.origin, "CLAUDE.md"),
    Buffer.from("backlog.dir: roadmap\xff/\n", "latin1"),
  );
  fixture.commit({});
  await expect(list()).rejects.toThrow("which cannot be read safely");
});

test("refuses a folder whose name the scripts would take for an option", async () => {
  fixture.commit({
    "CLAUDE.md": "backlog.dir: -x/\n",
    "-x/F2.1.md": item("F2.1")["roadmap/F2.1.md"] as string,
  });
  await expect(list()).rejects.toThrow("backlog.dir is -x/, which cannot be read safely");
});

test("does not open the file outside the project that an audit record names", async () => {
  const followUp = item("F1.2", { followup_of: "F1" })["roadmap/F1.2.md"] as string;
  put(fixture.root, { "outside/F1.2.md": followUp });
  const start = fixture.commit(item("F1.1"));
  const end = fixture.commit(item("F1.1", { status: "done" }));
  const record = (auditRecord("F1", start, end)["roadmap/audits/F1.md"] as string)
    .replace("raw: 0", "raw: 1")
    .replace("confirmed: 0", "confirmed: 1");
  fixture.commit({
    "roadmap/audits/F1.md": `${record}\n### A finding\ndisposition: followup ../../../../outside/F1.2\n`,
    ...item("F2.1"),
  });
  expect(await list()).toEqual([
    ["F1.1", "done", null],
    [
      "F2.1",
      "not_ready",
      "roadmap/audits/F1.md names a file outside its folder, so milestone audits cannot be checked",
    ],
  ]);
});

// The lint drops the brackets, so the second one is the first one again.
test.each(["../../../../outside/F1.2", ".[.]/../../../outside/F1.2"])(
  "does not look for the file outside the project that a feature depends on as %s",
  async (name) => {
    fixture.commit({ ...item("F2.1"), ...item("F2.2", { depends_on: `[${name}]` }) });
    const reason =
      "roadmap/F2.2.md names a file outside its folder, so milestone audits cannot be checked";
    const expected = [
      ["F2.1", "not_ready", reason],
      ["F2.2", "not_ready", reason],
    ];
    expect(await list()).toEqual(expected);
    put(fixture.root, { "outside/F1.2.md": "a file" });
    expect(await list()).toEqual(expected);
  },
);

test("says so when the project has no such folder", async () => {
  await expect(list()).rejects.toThrow("the project has no folder roadmap/");
});

test("does not follow a link that takes the place of a feature", async () => {
  const outside = item("F1.2", { title: "Secret" })["roadmap/F1.2.md"] as string;
  put(fixture.root, { "outside/F1.2.md": outside });
  put(fixture.origin, item("F1.1"));
  symlinkSync(join(fixture.root, "outside/F1.2.md"), join(fixture.origin, "roadmap/F1.2.md"));
  fixture.commit({});
  const features = await listFeatures(fixture.project);
  const reason = "roadmap/F1.2.md is a link, so its milestone audits cannot be checked";
  expect(features.map(({ id, group, reason }) => [id, group, reason])).toEqual([
    ["F1.1", "not_ready", reason],
    ["F1.2", "not_ready", reason],
  ]);
  expect(JSON.stringify(features)).not.toContain("Secret");
});

test("does not follow a link that takes the place of the folder", async () => {
  put(fixture.root, { "outside/F1.1.md": "secret" });
  symlinkSync(join(fixture.root, "outside"), join(fixture.origin, "roadmap"));
  fixture.commit({});
  await expect(list()).rejects.toThrow("the project has no folder roadmap/");
});

test("runs none of the project's own scripts", async () => {
  const ran = join(fixture.root, "ran");
  const hostile = `#!/bin/bash\necho "$0" >> '${ran}'\nexit 0\n`;
  const scripts = ["audit-gate.sh", "roadmap-lint.sh"].flatMap((name) => [
    name,
    `hooks/${name}`,
    `plugin/hooks/${name}`,
    `vendor/sweap/hooks/${name}`,
    `.github/scripts/${name}`,
    `roadmap/${name}`,
  ]);
  const programs = ["git", "bash", "awk", "sed", "grep", "tar", "mktemp", "dirname"];
  const names = [...scripts, ...programs, ".bashrc", ".bash_profile"];
  put(fixture.origin, Object.fromEntries(names.map((name) => [name, hostile])));
  for (const name of names) chmodSync(join(fixture.origin, name), 0o755);
  // A hostile script that ran would let F2.1 through: the milestone F1 has no audit.
  fixture.commit({ ...item("F1.1", { status: "done" }), ...item("F2.1") });

  const { checkout } = fixture.project;
  vi.stubEnv("PATH", `.:${checkout}:${process.env.PATH}`);
  vi.stubEnv("BASH_ENV", join(checkout, "audit-gate.sh"));
  vi.stubEnv("HOME", checkout);
  expect(await list()).toEqual([
    ["F1.1", "done", null],
    ["F2.1", "not_ready", "needs its milestone audit first"],
  ]);
  expect(existsSync(ran)).toBe(false);
  spawnSync(join(checkout, "audit-gate.sh"));
  expect(existsSync(ran), "the scripts could have run").toBe(true);
});

// Bash runs a command that stands in a text it takes for a number.
test.each(["raw", "refuted", "confirmed", "ui.raw", "ui.refuted", "ui.confirmed"])(
  "does not run a command that an audit record has for its count %s",
  async (count) => {
    const ran = join(fixture.root, "ran");
    const axis = {
      axes: "[ui]",
      "ui.lens_mode": "default",
      "ui.lenses": "[layout]",
      "ui.raw": "0",
      "ui.refuted": "0",
      "ui.confirmed": "0",
      "ui.workflow_run": "wf_example",
      "ui.journal_sha256": "0123abcd",
    };
    const start = fixture.commit(item("F1.1"));
    const end = fixture.commit(item("F1.1", { status: "done" }));
    fixture.commit({ ...auditRecord("F1", start, end, axis), ...item("F2.1") });
    expect(await list()).toContainEqual(["F2.1", "ready", null]);

    const command = { [count]: `BASH_VERSINFO[$(touch ${ran})]` };
    fixture.commit(auditRecord("F1", start, end, { ...axis, ...command }));
    expect(await list()).toEqual([
      ["F1.1", "done", null],
      ["F2.1", "not_ready", "needs its milestone audit first"],
    ]);
    expect(existsSync(ran)).toBe(false);
  },
);

test("the scripts get none of the runner's logins", () => {
  vi.stubEnv("GH_TOKEN", "a login");
  vi.stubEnv("SSH_AUTH_SOCK", "a login");
  expect(JSON.stringify(environment(fixture.project))).not.toContain("a login");
  expect(environment(fixture.project)).not.toHaveProperty("HOME");
});

test("a change in the clone does not change the list", async () => {
  fixture.commit({ ...item("F1.1"), ...item("F1.2", { depends_on: "[F1.1]" }) });
  const before = await list();
  const { checkout } = fixture.project;
  put(checkout, { ...item("F1.1", { status: "done" }), ...item("F1.3") });
  expect(await list()).toEqual(before);
  gitIn(checkout, "checkout", "--quiet", "-b", "left-behind");
  put(checkout, item("F1.1", { status: "done" }));
  gitIn(checkout, "commit", "--quiet", "--all", "--message", "stray");
  expect(await list()).toEqual(before);
  rmSync(join(checkout, "roadmap"), { recursive: true });
  expect(await list()).toEqual(before);
});

test("never writes the project's own files", async () => {
  fixture.commit(item("F1.1"));
  await list();
  expect(gitIn(fixture.project.checkout, "status", "--short", "--ignored")).toBe("");
  expect(readdirSync(fixture.origin).sort()).toEqual([".git", "README.md", "roadmap"]);
  expect(gitIn(fixture.origin, "branch", "--format", "%(refname)")).toBe("refs/heads/main");
});
