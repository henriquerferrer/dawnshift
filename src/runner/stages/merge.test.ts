// How run 1 ends once it has a pull request, in the real loop. What comes before is made up.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { write } from "../../core/db/open.ts";
import { gitIn, item } from "../projects/fixture.ts";
import { BRANCH, commits, DONE, RunFixture, waits } from "./fixture.ts";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

let fixture: RunFixture;
beforeEach(() => {
  fixture = new RunFixture();
});
afterEach(() => fixture.end());

const PENDING = "pending a check is running";
const MINUTE = 60_000;
const FILE = "roadmap/F1.1.md";
const state = (number = 1) => fixture.pulls.find((pull) => pull.number === number)?.state;
const closes = (number = 1) => expect.poll(() => state(number), { timeout: MINUTE }).toBe("closed");
const lookups = () => fixture.asked("api").filter((args) => args[1]?.includes("pulls?"));
/** GitHub merges the pull request, with these files in place of what the run has. */
const mergesWith = (files: Record<string, string> = {}, ...gone: string[]) => {
  lands(files, ...gone);
  showsMerged();
};
/** The merge is on the default branch, and the pull request does not show it yet. */
const lands = (files: Record<string, string> = {}, ...gone: string[]) => {
  gitIn(fixture.origin, "merge", "--quiet", "--squash", BRANCH);
  for (const file of gone) gitIn(fixture.origin, "rm", "--quiet", "--force", file);
  fixture.commit(files);
};
const showsMerged = () => {
  fixture.onGitHub(({ pulls }) => {
    const [pull] = pulls ?? [];
    Object.assign(pull ?? {}, { state: "closed", merged_at: new Date().toISOString() });
    if (pull) pull.sha = fixture.onOrigin();
  });
};

test("a feature whose checks pass is merged, with nothing more to say", async () => {
  await fixture.start("merged");
  expect(fixture.run()).toMatchObject({ status: "merged", reason: null });
  expect(fixture.asked("pr", "merge")).toHaveLength(1);
  expect(gitIn(fixture.origin, "show", `main:${FILE}`)).toBe(DONE[FILE]?.trim());
  expect(gitIn(fixture.origin, "show", "main:src/a.ts")).toBe("one");
});

describe("the feature's file is not what it should be after the merge", () => {
  const [text = ""] = Object.values(DONE);
  test.each<[string, Record<string, string>, RegExp]>([
    ["its status was not set", item("F1.1"), /status: todo/],
    ["another line changed", { [FILE]: text.replace("it works", "it hums") }, /it hums/],
    ["a line came", { [FILE]: `${text}\nMore.\n` }, /More/],
    ["a line went", { [FILE]: text.replace("Do it.\n", "") }, /Do it/],
  ])("%s: the run is merged and says so, and the next one can start", async (_, files, reason) => {
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    mergesWith(files);
    await fixture.reaches("merged");
    expect(fixture.run().reason).toMatch(reason);
    expect(fixture.run().reason).toContain(FILE);
    expect(fixture.events().at(-1)).toMatchObject({ kind: "merged", detail: fixture.run().reason });
    fixture.restart({ publish: waits });
    expect(await fixture.engine.start("example", "F1.1")).toEqual({ id: 2 });
  });

  test("it is gone", async () => {
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    mergesWith(item("F1.2"), FILE);
    await fixture.reaches("merged");
    expect(fixture.run().reason).toMatch(/F1\.1\.md .*it is not there/);
  });

  test("a commit was merged that Dawnshift did not send", async () => {
    fixture.restart({ checks: waits });
    await fixture.start("checks running");
    gitIn(fixture.origin, "checkout", "--quiet", BRANCH);
    fixture.commit({ "src/a.ts": "theirs\n" });
    gitIn(fixture.origin, "checkout", "--quiet", "main");
    mergesWith({ "src/a.ts": "theirs\n" });
    fixture.restart();
    await fixture.reaches("merged");
    expect(fixture.run().reason).toContain("someone else pushed");
  });
});

test.each(["publish", "checks", "merge"] as const)(
  "a runner killed right after the merge finds in %s that it is merged, though the file says done",
  async (stage) => {
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    fixture.restart({ checks: waits });
    mergesWith();
    fixture.set({ stage });
    const { ticks } = fixture;
    fixture.restart();
    await fixture.reaches("merged");
    expect(fixture.run()).toMatchObject({ status: "merged", reason: null });
    expect(fixture.ticks - ticks, "one that had begun").toBeLessThanOrEqual(1);
  },
);

test.each(["publish", "checks", "merge"] as const)(
  "GitHub shows a merge a while later than the default branch has it: %s waits for that",
  async (stage) => {
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    fixture.restart({ checks: waits });
    await fixture.idle();
    lands();
    fixture.set({ stage });
    const { ticks } = fixture;
    const before = lookups().length;
    fixture.restart();
    await expect.poll(() => lookups().length, { timeout: MINUTE }).toBeGreaterThan(before + 2);
    expect(fixture.run().status).toBe("running");
    showsMerged();
    await fixture.reaches("merged");
    expect(fixture.run()).toMatchObject({ status: "merged", reason: null });
    expect(fixture.ticks).toBe(ticks);
  },
);

describe("Stop", () => {
  test("closes the pull request with a comment and keeps its branch, and a new run has its own", async () => {
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    const sent = fixture.onOrigin();
    fixture.engine.stop(1);
    expect(fixture.run().status).toBe("stopped");
    await closes();
    await expect.poll(() => fixture.pulls[0]?.said.length, { timeout: MINUTE }).toBe(1);
    expect(fixture.pulls[0]?.said[0]?.body).toMatch(/stopped.*Dawnshift/);
    await expect.poll(() => fixture.kinds().at(-1), { timeout: MINUTE }).toBe("closed");
    expect(fixture.onOrigin()).toBe(sent);
    expect(fixture.run().status).toBe("stopped");

    fixture.build = commits({ "src/a.ts": "anew\n" });
    const { id } = await fixture.engine.start("example", "F1.1");
    await fixture.reaches("checks running", id);
    expect(fixture.pulls).toMatchObject([
      { number: 1, state: "closed", head: { ref: BRANCH } },
      { number: 2, state: "open", head: { ref: "dawnshift/F1.1-run-2" } },
    ]);
    expect(fixture.onOrigin()).toBe(sent);
  });

  test("closes it too when the run went back to a fixer, and when it is stuck", async () => {
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    fixture.restart({ checks: waits });
    fixture.set({ stage: "fix" });
    fixture.engine.stop(1);
    await closes();
  });

  test("closes it with the comment also when GitHub refuses that at first, and writes it once", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const reports = () => report.mock.calls.filter(([text]) => /pull request of run 1/.test(text));
    const last = () => expect.poll(() => fixture.kinds().at(-1), { timeout: MINUTE });
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    fixture.onGitHub((github) => {
      github.refuses = "issues/1/comments";
    });
    fixture.engine.stop(1);
    await expect.poll(() => reports().length, { timeout: MINUTE }).toBe(1);
    expect(state()).toBe("closed");
    expect(fixture.kinds().at(-1)).toBe("stopped");
    fixture.onGitHub((github) => {
      delete github.refuses;
    });
    fixture.skip(MINUTE);
    await last().toBe("closed");
    expect(fixture.pulls[0]?.said.map(({ body }) => body)).toEqual([
      expect.stringMatching(/stopped.*Dawnshift/),
    ]);

    // As after a runner that was killed before it could save that.
    write(fixture.db, () => {
      fixture.db.prepare("DELETE FROM run_events WHERE kind = 'closed'").run();
    });
    fixture.restart();
    await last().toBe("closed");
    expect(fixture.pulls[0]?.said).toHaveLength(1);
  });

  test("before there is a pull request asks GitHub nothing", async () => {
    fixture.restart({ publish: waits });
    const { build } = fixture;
    fixture.build = () => {
      throw new Error("no luck");
    };
    await fixture.engine.start("example", "F1.1");
    await expect.poll(() => fixture.run().attempts, { timeout: MINUTE }).toBe(1);
    fixture.engine.stop(1);
    // Stopped runs are seen to in their order, so what is asked about the next one comes later.
    fixture.driverSays(PENDING);
    fixture.build = build;
    fixture.restart();
    const { id } = await fixture.engine.start("example", "F1.1");
    await fixture.reaches("checks running", id);
    fixture.engine.stop(id);
    await expect.poll(() => fixture.kinds(id).at(-1), { timeout: MINUTE }).toBe("closed");
    expect(fixture.asked().filter((args) => args.join(" ").includes(BRANCH))).toEqual([]);
    expect(fixture.kinds().at(-1)).toBe("stopped");
  });

  test("without GitHub ends the run all the same, and closing is tried again, also by a new runner", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    fixture.onGitHub((github) => {
      github.down = true;
    });
    fixture.engine.stop(1);
    expect(fixture.run().status).toBe("stopped");
    const reports = () => report.mock.calls.filter(([text]) => /pull request of run 1/.test(text));
    await expect.poll(() => reports().length, { timeout: MINUTE }).toBe(1);
    fixture.skip(MINUTE);
    await expect.poll(() => reports().length, { timeout: MINUTE }).toBe(2);
    expect(state()).toBe("open");
    fixture.restart();
    await expect.poll(() => reports().length, { timeout: MINUTE }).toBe(3);
    fixture.onGitHub((github) => {
      github.down = false;
    });
    fixture.skip(MINUTE);
    await closes();
    await expect.poll(() => fixture.kinds().at(-1), { timeout: MINUTE }).toBe("closed");
    expect(fixture.run().status).toBe("stopped");
  });

  test("while the pull request is being opened leaves none open", async () => {
    fixture.holdsAnswers = "-f title=";
    await fixture.start("publish running");
    const creates = () => fixture.asked("api", "--method", "POST").length;
    await expect.poll(creates, { timeout: MINUTE }).toBe(1);
    fixture.engine.stop(1);
    expect(fixture.run().status).toBe("stopped");
    expect(fixture.pulls).toEqual([]);
    fixture.holdsAnswers = false;
    await expect.poll(() => fixture.kinds().at(-1), { timeout: MINUTE }).toBe("closed");
    expect(fixture.pulls).toMatchObject([{ state: "closed", merged_at: null }]);
  });

  test("during a merge asks GitHub once, and a run that merged is merged", async () => {
    fixture.holdsAnswers = "pr merge";
    await fixture.start("checks running");
    const merges = () => fixture.asked("pr", "merge").length;
    await expect.poll(merges, { timeout: MINUTE }).toBe(1);
    const before = lookups().length;
    // GitHub has merged it, and the driver has not heard of that yet.
    mergesWith();
    fixture.engine.stop(1);
    expect(fixture.run().status).toBe("stopped");
    await fixture.reaches("merged");
    expect(fixture.run()).toMatchObject({ status: "merged", stop_requested: 1, reason: null });
    expect(lookups().length - before).toBe(1);
    expect(fixture.pulls[0]?.said, "it is not closed, so nothing is written there").toEqual([]);
    fixture.holdsAnswers = false;
  });

  test("ends a tick at once, so that nothing merges after it", async () => {
    // The driver looks again after some seconds.
    delete fixture.programs.env.SWEAP_MERGE_MAX_ITER;
    fixture.programs.env.SWEAP_MERGE_SLEEP = "20";
    const run = fixture.checks({ name: "test", conclusion: "success" });
    fixture.onGitHub((github) => {
      Object.assign(github.runs[0] ?? {}, { status: "in_progress", conclusion: null });
    });
    await fixture.start("checks running");
    const looks = () => fixture.asked("api").filter((args) => args[1]?.includes("actions/runs?"));
    await expect.poll(() => looks().length, { timeout: MINUTE }).toBeGreaterThan(0);
    const begun = Date.now();
    fixture.engine.stop(1);
    fixture.onGitHub((github) => {
      github.runs = [run];
    });
    await closes();
    expect(Date.now() - begun).toBeLessThan(15_000);
    expect(fixture.asked("pr", "merge")).toEqual([]);
  });

  test("closes Dawnshift's own pull request, and not a newer one that a stranger opened from its branch", async () => {
    fixture.release();
    fixture.driverSays(PENDING);
    await fixture.start("checks running");
    const theirs = fixture.strangerOpens("production");
    fixture.engine.stop(1);
    await expect.poll(() => fixture.kinds().at(-1), { timeout: MINUTE }).toBe("closed");
    expect(state(1)).toBe("closed");
    expect(state(theirs)).toBe("open");
    expect(fixture.pulls.find(({ number }) => number === theirs)?.said).toEqual([]);
  });

  test("leaves a fork's pull request with the run's branch name alone", async () => {
    fixture.driverSays(PENDING);
    const theirs = [fixture.fork("stranger"), fixture.fork("{owner}")];
    await fixture.start("checks running");
    fixture.engine.stop(1);
    await closes(3);
    await expect.poll(() => fixture.kinds().at(-1), { timeout: MINUTE }).toBe("closed");
    for (const number of theirs) {
      expect(state(number)).toBe("open");
      expect(fixture.pulls.find((pull) => pull.number === number)?.said).toEqual([]);
    }
  });
});
