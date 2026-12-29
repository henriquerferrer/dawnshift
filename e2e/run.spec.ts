// The Run screen, and /runs that leads to it. Where a test is about Stop and Retry, a real runner is
// started whose stages only work. Else the test saves what the runner would.
import { expect, type Page } from "@playwright/test";
import { answerCommand, claimCommand } from "../src/core/commands.ts";
import { Stage, Status } from "../src/core/contract.ts";
import { type Db, openDb } from "../src/core/db/open.ts";
import type { Run } from "../src/core/runs.ts";
import { databasePath } from "../src/core/settings.ts";
import { Engine, type Stages } from "../src/runner/loop/engine.ts";
import type { Outcome } from "../src/runner/loop/machine.ts";
import { type App, test as base } from "./app.ts";
import {
  addEvent,
  addProject,
  addRun,
  ask,
  changeRun,
  getStuck,
  runnerAnswers,
  runnerIsSilent,
} from "./seed.ts";
import { checkLayout } from "./surface-contract.ts";

const test = base.extend<{ db: Db }>({
  db: async ({ app }, use) => {
    const db = openDb(databasePath(app.dataDir), "normal");
    runnerAnswers(db);
    addProject(app.dataDir, "https://github.com/example/caduceus.git");
    await use(db);
    db.close();
  },
});

test.describe.configure({ mode: "parallel" });

const FUNCTIONS = "**/_serverFn/**";
const MINUTE = 60_000;

const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const stop = (page: Page) => button(page, "Stop");
const retry = (page: Page) => button(page, "Retry");
const dialog = (page: Page) => page.getByRole("dialog", { name: "Stop this run?" });
const confirm = (page: Page) => dialog(page).getByRole("button", { name: "Stop the run" });
const events = (page: Page) =>
  page.getByRole("region", { name: "What happened" }).getByRole("listitem");
/** Where the status is, and what says it to a screen reader. */
const status = (page: Page) =>
  page
    .getByRole("region", { name: /^F2\.4/ })
    .getByRole("status")
    .first();
const reason = (page: Page) => page.getByRole("note");
const focused = (page: Page) => page.locator(":focus");

async function open(app: App, page: Page, address = "/runs/1"): Promise<void> {
  await app.start();
  await page.goto(app.url + address);
  await page.waitForLoadState("networkidle");
}

/** Starts the real runner, with a project that it can look for without a network. */
async function startRunner(app: App): Promise<void> {
  addProject(app.dataDir);
  await app.startRunner("e2e/runner.worker.ts");
}

/** Fails when the page was loaded again since. */
async function watchReloads(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  return async () => {
    expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
  };
}

/** Presses a button that sends a command. Returns once the page has the reply, and asks for the answer. */
async function send(page: Page, press: () => Promise<void>): Promise<void> {
  const replied = page.waitForResponse((response) => response.request().method() === "POST");
  await press();
  await (await replied).finished();
  await page.waitForLoadState("networkidle");
}

/** Goes to another tab. Returns what comes back. */
async function leave(page: Page): Promise<() => Promise<void>> {
  // Else Playwright has the page believe that it always has the focus.
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  const hasFocus = () => page.evaluate(() => document.hasFocus());
  const comeBack = async () => {
    await page.bringToFront();
    await expect.poll(hasFocus).toBe(true);
  };
  await comeBack();
  await expect(focused(page)).toBeVisible();
  const other = await page.context().newPage();
  await other.bringToFront();
  await expect.poll(hasFocus).toBe(false);
  return comeBack;
}

/** Makes the browser one that does not know `overflow-anchor`, as Safari is. */
async function keepNoPlace(page: Page): Promise<void> {
  await page.addInitScript(() => {
    CSS.supports = () => false;
    addEventListener("DOMContentLoaded", () => {
      document.documentElement.style.setProperty("overflow-anchor", "none");
      document.body.style.setProperty("overflow-anchor", "none");
    });
  });
}

/** What a run needs besides its status for the database to take it. */
const COLUMNS: Record<Status, Partial<Run>> = {
  running: {},
  waiting_answer: {},
  waiting_usage: { resume_at: Date.now() + 30 * MINUTE },
  stuck: { reason: "the tests need a database" },
  stopped: { ended_at: Date.now() },
  merged: { ended_at: Date.now(), stage: "merge" },
};

test("every status has its own words", async ({ app, db, page }) => {
  test.setTimeout(60_000);
  const id = addRun(db);
  await open(app, page);
  const said = new Set<string>();
  for (const name of Status.options) {
    const clean = { resume_at: null, reason: null, ended_at: null, stage: "build" } as const;
    changeRun(db, id, { ...clean, status: name, ...COLUMNS[name] });
    const before = [...said].at(-1) ?? "";
    await expect(status(page)).not.toHaveText(before);
    const words = await status(page).innerText();
    expect(words).toMatch(/\p{L}{3}/u);
    expect(words).not.toMatch(/_|undefined|null/);
    said.add(words);
    await checkLayout(page, "runs");
  }
  expect(said.size).toBe(Status.options.length);
});

test("while it runs, every stage has its own words", async ({ app, db, page }) => {
  const id = addRun(db);
  await open(app, page);
  const said = new Set<string>();
  for (const stage of Stage.options) {
    changeRun(db, id, { stage });
    await expect.poll(async () => said.has(await status(page).innerText())).toBe(false);
    said.add(await status(page).innerText());
  }
  expect(said.size).toBe(Stage.options.length);
});

test("the header has the feature, the stage, and how long the run has been going", async ({
  app,
  db,
  page,
}) => {
  const id = addRun(db, { stage: "review", started_at: Date.now() - 72 * MINUTE });
  await page.clock.install();
  await open(app, page);
  const header = page.getByRole("region", { name: "F2.4 Invitations can be sent again" });
  await expect(header).toContainText("caduceus");
  await expect(header).toContainText("Run 1");
  await expect(header).toContainText("going for 1 h 12 min");
  await expect(header.getByRole("img", { name: "Review" })).toBeVisible();
  await page.clock.fastForward("02:00");
  await expect(header).toContainText("going for 1 h 14 min");

  changeRun(db, id, { status: "stopped", ended_at: Date.now() + 3 * 60 * MINUTE });
  await expect(header).toContainText("took 4 h 12 min");
});

test("waiting for the Claude plan says when it carries on, with the day if that is far off", async ({
  app,
  db,
  page,
}) => {
  const at = (ms: number, day: boolean) =>
    page.evaluate(
      ([ms, day]) =>
        new Date(ms as number).toLocaleString("en-GB", {
          ...(day && { day: "numeric", month: "short" }),
          hour: "2-digit",
          minute: "2-digit",
        }),
      [ms, day] as const,
    );
  const soon = Date.now() + 90 * MINUTE;
  const id = addRun(db, { status: "waiting_usage", resume_at: soon });
  await open(app, page);
  await expect(status(page)).toContainText(`carries on at ${await at(soon, false)}`);
  const far = Date.now() + 3 * 24 * 60 * MINUTE;
  changeRun(db, id, { resume_at: far });
  await expect(status(page)).toContainText(`carries on at ${await at(far, true)}`);
});

test("a run that waits for an answer leads to the question", async ({ app, db, page }) => {
  ask(db);
  await open(app, page);
  await main(page).getByRole("link", { name: "Answer the question" }).click();
  await expect(page).toHaveURL(`${app.url}/waiting`);
  await page.goBack();
  await expect(page).toHaveURL(`${app.url}/runs/1`);
});

test("a merged run shows its reason as a notice, and one without shows none", async ({
  app,
  db,
  page,
}) => {
  const why = 'roadmap/F2.4.md is not as the run should have left it: line 4 is "status: todo"';
  addRun(db, { status: "merged", stage: "merge", ended_at: Date.now(), reason: why });
  addRun(db, { status: "merged", stage: "merge", ended_at: Date.now() });
  await open(app, page);
  await expect(reason(page)).toHaveText(why);
  await expect(main(page).getByRole("button")).toHaveCount(0);
  await checkLayout(page, "runs");

  await page.goto(`${app.url}/runs/2`);
  await expect(status(page)).toContainText("Merged");
  await expect(reason(page)).toHaveCount(0);
  await expect(main(page).getByRole("button")).toHaveCount(0);
});

for (const how of ["the browser keeps the place", "the page keeps it, as in Safari"]) {
  test(`an open run goes from Build to Review to Merged in place: ${how}`, async ({
    app,
    db,
    page,
  }) => {
    test.setTimeout(60_000);
    if (how.includes("Safari")) await keepNoPlace(page);
    let end: (outcome: Outcome) => void = () => {};
    let note: (text: string) => void = () => {};
    const work = (_: Run, ctx: { note: (text: string, detail?: string) => void }) =>
      new Promise<Outcome>((resolve) => {
        note = (text) => ctx.note(text, "Some more about it.");
        end = resolve;
      });
    const engine = new Engine(
      db,
      Object.fromEntries(Stage.options.map((stage) => [stage, work])) as unknown as Stages,
      async () => ({ id: "caduceus", features: [] }),
    );
    const next = async (outcome: Outcome) => {
      const before = end;
      end(outcome);
      if (outcome.kind !== "merged") await expect.poll(() => end !== before).toBe(true);
    };
    addRun(db);
    engine.look();
    for (let number = 1; number <= 15; number++) note(`Step ${number}`);

    await page.setViewportSize({ width: 390, height: 700 });
    await open(app, page);
    const notReloaded = await watchReloads(page);
    await expect(status(page)).toContainText("Building");
    await expect(events(page).first()).toContainText("Step 15");
    await expect(events(page).last()).toContainText("Started");

    // At the top the page stays at the top, and the news is there.
    note("Step 16");
    await expect(events(page).first()).toContainText("Step 16");
    expect(await page.evaluate(() => scrollY)).toBe(0);

    const reading = events(page).filter({ hasText: /Step 7(?!\d)/ });
    await reading.evaluate((element) =>
      scrollTo(0, scrollY + element.getBoundingClientRect().top - 200),
    );
    const place = async () => Math.round((await reading.boundingBox())?.y ?? Number.NaN);
    const before = await place();
    expect(before).toBeGreaterThan(100);
    const stays = async () =>
      expect.poll(async () => Math.abs((await place()) - before)).toBeLessThan(2);

    await next({ kind: "done" });
    await expect(status(page)).toContainText("Reviewing");
    await expect(events(page).first()).toContainText("Built");
    await stays();
    await next({ kind: "done" });
    await next({ kind: "done" });
    await next({ kind: "merged", reason: "the file is not as it should be" });
    await expect(status(page)).toContainText("Merged");
    await expect(events(page).first()).toContainText("Merged");
    await stays();
    await notReloaded();
  });
}

for (const how of ["the browser keeps the place", "the page keeps it, as in Safari"]) {
  test(`a run that ends leaves the reader in place when Stop had the focus: ${how}`, async ({
    app,
    db,
    page,
  }) => {
    if (how.includes("Safari")) await keepNoPlace(page);
    const id = addRun(db);
    for (let number = 1; number <= 25; number++) addEvent(db, id, "note", `Step ${number}`);
    await page.setViewportSize({ width: 390, height: 700 });
    await open(app, page);
    await stop(page).click();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(stop(page)).toBeFocused();

    await page.mouse.move(195, 350);
    await page.mouse.wheel(0, 900);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(900);
    const reading = events(page).filter({ hasText: /Step 15/ });
    await expect(reading).toBeInViewport();
    await expect(stop(page)).not.toBeInViewport();
    const place = async () => (await reading.boundingBox())?.y ?? Number.NaN;
    const before = await place();

    changeRun(db, id, { status: "merged", stage: "merge", ended_at: Date.now() });
    await expect(status(page)).toContainText("Merged");
    await expect(stop(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    expect(Math.abs((await place()) - before)).toBeLessThan(2);
  });
}

test("Stop, then confirm: the run reads Stopped, and the focus is on something visible", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  addRun(db);
  await startRunner(app);
  await open(app, page);
  await stop(page).press("Enter");
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(dialog(page)).toBeHidden();
  await expect(stop(page)).toBeFocused();
  await expect(status(page)).toContainText("Running");
  expect(db.prepare("SELECT count(*) FROM commands").pluck().get()).toBe(0);

  await stop(page).press("Enter");
  await page.keyboard.press("Tab");
  await expect(confirm(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status(page)).toContainText("Stopped");
  await expect(events(page).first()).toContainText("Stopped");
  await expect(main(page).getByRole("button")).toHaveCount(0);
  await expect(focused(page)).toBeVisible();
  await expect(page).toHaveURL(`${app.url}/runs/1`);
});

test("the confirmation says what becomes of the work, with and without a pull request", async ({
  app,
  db,
  page,
}) => {
  const id = addRun(db);
  await open(app, page);
  await stop(page).click();
  await expect(dialog(page)).toContainText(/copy .* is kept on the Mac mini/);
  await expect(dialog(page)).not.toContainText("pull request");
  // One that is opened meanwhile changes the words.
  changeRun(db, id, { stage: "checks", pr_number: 7 });
  await expect(dialog(page)).toContainText(/pull request closes.* work stays on GitHub/);
  await expect(dialog(page)).not.toContainText("Mac mini");
  await checkLayout(page, "runs");
});

test("a run that ends while the confirmation is open leaves the focus on something visible", async ({
  app,
  db,
  page,
}) => {
  const id = addRun(db);
  await open(app, page);
  await stop(page).press("Enter");
  await expect(dialog(page)).toBeVisible();
  changeRun(db, id, { status: "merged", ended_at: Date.now() });
  await expect(status(page)).toContainText("Merged");
  await expect(dialog(page)).toHaveCount(0);
  await expect(focused(page)).toBeVisible();
});

for (const [choice, left] of [
  ["Stop the run", "Stopping"],
  ["Cancel", "Stop"],
] as const) {
  test(`a run that ends while the owner is in another tab leaves the focus on something visible, after ${choice}`, async ({
    app,
    db,
    page,
  }) => {
    const id = addRun(db);
    await open(app, page);
    await stop(page).press("Enter");
    await dialog(page).getByRole("button", { name: choice }).press("Enter");
    await expect(dialog(page)).toBeHidden();
    await expect(button(page, left)).toBeFocused();
    const saved = () => db.prepare("SELECT kind FROM commands").pluck().all();
    await expect.poll(saved).toEqual(choice === "Cancel" ? [] : ["stop"]);

    const comeBack = await leave(page);
    changeRun(db, id, { status: "stopped", ended_at: Date.now() });
    await expect(status(page)).toContainText("Stopped");
    await expect(main(page).getByRole("button")).toHaveCount(0);
    await comeBack();
    await expect(focused(page)).toBeVisible();
  });
}

test("a Stop that nobody takes says so after 15 seconds, and stands", async ({ app, db, page }) => {
  runnerIsSilent(db);
  const id = addRun(db);
  await page.clock.install();
  await open(app, page);
  await stop(page).click();
  await send(page, () => confirm(page).click());
  await expect(button(page, "Stopping")).toBeVisible();
  expect(db.prepare("SELECT kind FROM commands").pluck().all()).toEqual(["stop"]);
  await page.clock.fastForward("00:15");
  await expect(main(page)).toContainText("stops as soon as the runner is back");
  await expect(button(page, "Stopping")).toBeVisible();
  await checkLayout(page, "runs");

  const command = claimCommand(db);
  expect(command).toMatchObject({ kind: "stop", payload: { id } });
  changeRun(db, id, { status: "stopped", ended_at: Date.now() });
  answerCommand(db, command?.id as number, { ok: true, result: null });
  await expect(status(page)).toContainText("Stopped");
  await expect(main(page)).not.toContainText("as soon as");
});

test("a Stop whose reply is lost says that it is not known", async ({ app, db, page }) => {
  addRun(db);
  await open(app, page);
  await page.route(FUNCTIONS, (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  await stop(page).click();
  await confirm(page).click();
  await expect(main(page)).toContainText("No reply came");
  await expect(stop(page)).toBeFocused();
});

test("Retry takes a stuck run off Waiting and shows it running", async ({ app, db, page }) => {
  test.setTimeout(60_000);
  getStuck(db, "the tests need a database");
  await startRunner(app);
  await open(app, page, "/waiting");
  const waiting = page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: /^Waiting/ });
  await expect(waiting).toHaveText(/^Waiting\s*1$/);
  await main(page).getByRole("link", { name: /F2\.4/ }).click();
  await expect(page).toHaveURL(`${app.url}/runs/1`);
  await expect(reason(page)).toHaveText("the tests need a database");

  await retry(page).press("Enter");
  await expect(status(page)).toContainText("Running");
  await expect(events(page).first()).toContainText("You asked for another try");
  await expect(retry(page)).toHaveCount(0);
  await expect(reason(page)).toHaveCount(0);
  await expect(waiting).toHaveText(/^Waiting\s*$/);
  await expect(focused(page)).toBeVisible();
  await expect(page).toHaveURL(`${app.url}/runs/1`);
  await waiting.click();
  await expect(main(page)).toContainText("Nothing needs you right now.");
});

test("a Retry that comes to nothing says why, and the next one starts afresh", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  const id = getStuck(db, "the tests need a database");
  await page.clock.install();
  await open(app, page);
  const commands = () => db.prepare<[], number>("SELECT count(*) FROM commands").pluck().get();
  await send(page, () => retry(page).click());
  expect(commands()).toBe(1);
  await page.clock.fastForward("00:15");
  await expect(main(page)).toContainText(
    "The runner is not answering, so nothing was tried again.",
  );
  expect(claimCommand(db)).toBeUndefined();

  await send(page, () => retry(page).click());
  expect(commands()).toBe(2);
  await expect(main(page)).not.toContainText("nothing was tried again");
  answerCommand(db, claimCommand(db)?.id as number, {
    ok: false,
    reason: "interrupted, try again",
  });
  await expect(main(page)).toContainText("Not tried again: interrupted, try again");
  await expect(retry(page)).toBeVisible();
  await checkLayout(page, "runs");

  // What was said is about that time.
  changeRun(db, id, { status: "running", reason: null });
  await expect(retry(page)).toHaveCount(0);
  changeRun(db, id, { status: "stuck", reason: "another reason" });
  await expect(reason(page)).toHaveText("another reason");
  await expect(main(page)).not.toContainText("Not tried again");
});

test("a check that failed and was run again shows both results", async ({ app, db, page }) => {
  const id = addRun(db, { stage: "checks", pr_number: 7 });
  addEvent(db, id, "done", "Sent to GitHub", { stage: "publish" });
  const log = `The check e2e failed on GitHub. Its log ends like this:\n${"a line\n".repeat(40)}last`;
  addEvent(db, id, "findings", "A check failed", { stage: "checks", detail: log });
  const nothing = "The test timed out, and the change does not touch it.";
  addEvent(db, id, "nothing_to_fix", "Nothing to fix, so the check runs again", {
    stage: "fix",
    detail: nothing,
  });
  addEvent(db, id, "note", "The failed check is run again", { stage: "checks", detail: nothing });
  addEvent(db, id, "note", "The check passed this time", { stage: "checks" });
  await open(app, page);
  await expect(events(page)).toHaveText([
    /The check passed this time/,
    /The failed check is run again/,
    /Nothing to fix, so the check runs again/,
    /A check failed/,
    /Sent to GitHub/,
    /Started/,
  ]);
  const failed = events(page).filter({ hasText: "A check failed" });
  await expect(failed).toContainText("The check e2e failed on GitHub.");
  await expect(failed).not.toContainText("last");
  await failed.getByRole("button", { name: /^Show all/ }).click();
  await expect(failed).toContainText("last");
  await checkLayout(page, "runs");
  await failed.getByRole("button", { name: /^Show less/ }).click();
  await expect(failed).not.toContainText("last");
});

test("events lead to the pull request, and do not show the number of a commit", async ({
  app,
  db,
  page,
}) => {
  // The number of a pull request that Stop found is in the event alone.
  const id = addRun(db, { status: "stopped", stage: "publish", ended_at: Date.now() });
  addEvent(db, id, "note", "A builder starts on the feature", { detail: "ab12".repeat(10) });
  addEvent(db, id, "closed", "Closed the pull request #12", { stage: "publish" });
  await open(app, page);
  const link = events(page).first().getByRole("link", { name: "Pull request #12" });
  await expect(link).toHaveAttribute("href", "https://github.com/example/caduceus/pull/12");
  await expect(main(page)).not.toContainText("ab12");

  const other = addRun(db, {
    status: "merged",
    stage: "merge",
    pr_number: 7,
    ended_at: Date.now(),
  });
  addEvent(db, other, "done", "Sent to GitHub", { stage: "publish" });
  addEvent(db, other, "merged", "Merged", { stage: "merge" });
  await page.goto(`${app.url}/runs/${other}`);
  await expect(events(page).getByRole("link", { name: "Pull request #7" })).toHaveCount(2);

  // A project that is not on GitHub has no such address.
  addProject(app.dataDir);
  await page.reload();
  await expect(events(page).first()).toContainText("Merged");
  await expect(events(page).getByRole("link")).toHaveCount(0);
});

test("a response that arrives after a newer one does not replace it", async ({ app, db, page }) => {
  await page.addInitScript(() => {
    const sources: EventSource[] = [];
    Object.assign(window, { sources });
    window.EventSource = class extends EventSource {
      constructor(address: string | URL) {
        super(address);
        sources.push(this);
      }
    };
  });
  const id = addRun(db);
  await open(app, page);
  let letOldArrive = () => {};
  const held = new Promise<void>((resolve) => {
    letOldArrive = resolve;
  });
  let old = 0;
  await page.route(FUNCTIONS, async (route) => {
    // The first read of the run. Its answer is from now, and arrives later.
    const response = await route.fetch();
    if (!(await response.text()).includes("Invitations") || old > 0)
      return route.fulfill({ response });
    old++;
    await held;
    await route.fulfill({ response, headers: { ...response.headers(), "x-held": "1" } });
  });
  changeRun(db, id, { stage: "review" });
  await expect.poll(() => old).toBe(1);
  changeRun(db, id, { stage: "checks" });
  // As after a lost connection, when a read that is under way may never end.
  await page.evaluate(() =>
    (window as unknown as { sources: EventSource[] }).sources[0]?.dispatchEvent(new Event("open")),
  );
  await expect(status(page)).toContainText("checks");
  // The page may read the run again and so hide that the old answer was shown. So this keeps all that
  // the status says from here until the page has done its work on the old answer.
  const said = await status(page).evaluateHandle((element) => {
    const words: string[] = [];
    new MutationObserver(() => words.push(element.textContent ?? "")).observe(element, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    const handled = new Promise<void>((resolve) => {
      const { json } = Response.prototype;
      Response.prototype.json = async function () {
        const data = await json.call(this);
        // What the page does with it comes in the tasks after this one, and before the next frames.
        const later = (frames: number) =>
          frames ? requestAnimationFrame(() => setTimeout(later, 0, frames - 1)) : resolve();
        if (this.headers.has("x-held")) later(3);
        return data;
      };
    });
    return { words, handled };
  });
  letOldArrive();
  await said.evaluate(({ handled }) => handled);
  expect(await said.evaluate(({ words }) => words)).toEqual([]);
  await expect(status(page)).toContainText("checks");
});

test("/runs leads to the open run, also when a later one is over", async ({ app, db, page }) => {
  ask(db);
  addRun(db, { status: "stopped", ended_at: Date.now() });
  await open(app, page, "/waiting");
  await page.getByRole("link", { name: "Runs" }).click();
  await expect(page).toHaveURL(`${app.url}/runs/1`);
  await page.goBack();
  await expect(page).toHaveURL(`${app.url}/waiting`);
});

test("/runs leads to the latest run when all are over", async ({ app, db, page }) => {
  addRun(db, { status: "merged", ended_at: Date.now() });
  addRun(db, { status: "stopped", ended_at: Date.now() });
  await open(app, page, "/runs");
  await expect(page).toHaveURL(`${app.url}/runs/2`);
});

test("/runs says when there is no run, and leads to Project", async ({ app, db: _, page }) => {
  await open(app, page, "/runs");
  await expect(page).toHaveURL(`${app.url}/runs`);
  await expect(main(page)).toContainText("No runs yet.");
  await main(page).getByRole("link", { name: "Open the project" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Project");
});

test("/runs without a run leads on to the first one when it starts", async ({ app, db, page }) => {
  await open(app, page, "/waiting");
  await page.getByRole("link", { name: "Runs" }).click();
  await expect(main(page)).toContainText("No runs yet.");
  await main(page).getByRole("link", { name: "Open the project" }).focus();
  addRun(db);
  await expect(page).toHaveURL(`${app.url}/runs/1`);
  await expect(status(page)).toContainText("Running");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(`${app.url}/waiting`);
});

/**
 * Presses Project on the empty /runs, and has the first run start while the next screen is still being
 * read. Returns, once /runs has heard of the run, what lets that read end.
 */
async function startWhileLeavingRuns(app: App, db: Db, page: Page): Promise<() => void> {
  await page.clock.install();
  await open(app, page, "/runs");
  await expect(main(page)).toContainText("No runs yet.");
  let release = () => {};
  const released = new Promise<void>((done) => {
    release = done;
  });
  let held = 0;
  await page.route(FUNCTIONS, async (route) => {
    // The first read is the one of the next screen. Those that the run brings about go through.
    if (held++ === 0) await released;
    await route.fallback();
  });
  // The page's clock stands still, or "Loading" would take the place of /runs.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  await page.getByRole("link", { name: "Project", exact: true }).click();
  await expect.poll(() => held).toBe(1);
  addRun(db);
  await expect
    .poll(async () => {
      await page.clock.runFor(20);
      return main(page).getByText("No runs yet.").count();
    })
    .toBe(0);
  return release;
}

test("a first run that starts while the owner is leaving /runs does not bring them to it", async ({
  app,
  db,
  page,
}) => {
  const release = await startWhileLeavingRuns(app, db, page);
  release();
  await page.clock.resume();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Project");
  await page.waitForTimeout(1000);
  await expect(page).toHaveURL(`${app.url}/projects/caduceus`);
});

test("/runs leads on to a first run that started while the owner was leaving, if they come back", async ({
  app,
  db,
  page,
}) => {
  const release = await startWhileLeavingRuns(app, db, page);
  await page.getByRole("link", { name: "Runs" }).click();
  await page.clock.resume();
  await expect(page).toHaveURL(`${app.url}/runs/1`);
  await expect(status(page)).toContainText("Running");
  release();
});

test("/runs that leads on while the owner is in another tab keeps the focus on something visible", async ({
  app,
  db,
  page,
}) => {
  await open(app, page, "/runs");
  await main(page).getByRole("link", { name: "Open the project" }).focus();
  const comeBack = await leave(page);
  addRun(db);
  await expect(page).toHaveURL(`${app.url}/runs/1`);
  await expect(status(page)).toContainText("Running");
  await comeBack();
  await expect(focused(page)).toBeVisible();
});

test("/runs that cannot be read again says so, and Retry leads on", async ({ app, db, page }) => {
  test.setTimeout(60_000);
  await open(app, page, "/runs");
  let fails = true;
  await page.route(FUNCTIONS, (route) =>
    fails ? route.fulfill({ status: 500 }) : route.fallback(),
  );
  addRun(db);
  const unread = main(page).getByText("Whether there is a run could not be read again.");
  await expect(unread).toBeVisible({ timeout: 20_000 });
  await checkLayout(page, "runs");
  fails = false;
  await button(page, "Retry").last().press("Enter");
  await expect(page).toHaveURL(`${app.url}/runs/1`);
  await expect(status(page)).toContainText("Running");
});

test("Runs, pressed on the run that it leads to, adds nothing to go Back through", async ({
  app,
  db,
  page,
}) => {
  addRun(db, { status: "stopped", ended_at: Date.now() });
  addRun(db);
  await open(app, page, "/waiting");
  const runs = page.getByRole("link", { name: "Runs" });
  await runs.click();
  await expect(status(page)).toContainText("Running");
  await page.waitForLoadState("networkidle");
  await runs.click();
  await expect(page).toHaveURL(`${app.url}/runs/2`);
  await page.waitForLoadState("networkidle");
  await page.goBack();
  await expect(page).toHaveURL(`${app.url}/waiting`);

  // From another run it is a step like any other.
  await page.goto(`${app.url}/runs/1`);
  await page.waitForLoadState("networkidle");
  await runs.click();
  await expect(page).toHaveURL(`${app.url}/runs/2`);
  await page.goBack();
  await expect(page).toHaveURL(`${app.url}/runs/1`);
});

for (const address of ["/runs/2", "/runs/abc", "/runs/99999999999999999999"]) {
  test(`${address} says that there is no such run, and leads to Project`, async ({
    app,
    db,
    page,
  }) => {
    addRun(db);
    await open(app, page, address);
    await expect(main(page)).toContainText("There is no run at this address.");
    await main(page).getByRole("link", { name: "Open the project" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Project");
  });
}

test("a change of status is said from one live region, without the list", async ({
  app,
  db,
  page,
}) => {
  const id = addRun(db);
  for (let number = 1; number <= 5; number++) addEvent(db, id, "note", `Step ${number}`);
  await open(app, page);
  await expect(main(page).locator("[role=status] ol, [aria-live] ol, [role=log]")).toHaveCount(0);
  /** What the live regions of the page say from now on. */
  const heard = await page.evaluateHandle(() => {
    const said: { region: number; words: string }[] = [];
    const live = "[role=status], [role=alert], [role=log], [aria-live]";
    const regions: Element[] = [];
    const last = new Map<Element, string>();
    for (const region of document.querySelectorAll(live))
      last.set(region, region.textContent ?? "");
    new MutationObserver(() => {
      for (const region of document.querySelectorAll(live)) {
        const words = region.textContent ?? "";
        if (words === (last.get(region) ?? "")) continue;
        last.set(region, words);
        if (!regions.includes(region)) regions.push(region);
        said.push({ region: regions.indexOf(region), words });
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
    return said;
  });
  addEvent(db, id, "note", "Step 6");
  await expect(events(page).first()).toContainText("Step 6");
  expect(await heard.jsonValue()).toEqual([]);

  changeRun(db, id, { status: "stuck", reason: "the tests need a database" });
  addEvent(db, id, "stuck", "Stuck", { detail: "the tests need a database" });
  await expect(status(page)).toContainText("Stuck");
  await expect(events(page).first()).toContainText("Stuck");
  changeRun(db, id, { status: "merged", ended_at: Date.now(), reason: "a difference" });
  await expect(status(page)).toContainText("Merged");
  const said = await heard.jsonValue();
  expect(new Set(said.map(({ region }) => region)).size).toBe(1);
  expect(said).toHaveLength(2);
  expect(said[0]?.words).toContain("Stuck");
  expect(said[1]?.words).toContain("Merged");
  for (const { words } of said) expect(words).not.toContain("Step");
});

test("a run that cannot be read again keeps what it showed and offers Retry", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  const id = addRun(db);
  await open(app, page);
  let fails = true;
  await page.route(FUNCTIONS, async (route) => {
    const isRun = decodeURIComponent(route.request().url()).includes("payload=");
    return fails && isRun ? route.fulfill({ status: 500 }) : route.fallback();
  });
  changeRun(db, id, { stage: "review" });
  const unread = main(page).getByText("This run could not be read again.");
  await expect(unread).toBeVisible({ timeout: 20_000 });
  await expect(status(page)).toContainText("Building");
  await checkLayout(page, "runs");
  fails = false;
  await retry(page).press("Enter");
  await expect(unread).toHaveCount(0);
  await expect(status(page)).toContainText("Reviewing");
  await expect(focused(page)).toBeVisible();
});

test("on a stuck run that cannot be read again, each way to retry has a name of its own", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  const id = getStuck(db, "the tests need a database");
  await open(app, page);
  await page.route(FUNCTIONS, (route) => route.fulfill({ status: 500 }));
  changeRun(db, id, { reason: "another reason" });
  await expect(main(page).getByText("This run could not be read again.")).toBeVisible({
    timeout: 20_000,
  });
  // The third is the shell's.
  await expect(main(page).getByRole("button", { name: /^Retry/ })).toHaveCount(3, {
    timeout: 20_000,
  });
  await expect(button(page, "Retry reading the run")).toBeVisible();
  await expect(button(page, "Retry reading what waits for you")).toBeVisible();
  await expect(retry(page)).toHaveCount(1);
  await checkLayout(page, "runs");
});

test("the longest texts fit at 360px", async ({ app, db, page }) => {
  const word = "x".repeat(120);
  const id = addRun(db, {
    status: "stuck",
    feature_title: `A ${word} title that goes on for quite some time`,
    reason: `${word} `.repeat(20),
  });
  addEvent(db, id, "note", `${word} was noted`, { detail: `${word}\n`.repeat(20) });
  await open(app, page);
  await checkLayout(page, "runs");
  await reason(page)
    .getByRole("button", { name: /^Show all/ })
    .click();
  await checkLayout(page, "runs");
});
