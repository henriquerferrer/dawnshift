// The Project screen. Where a test is about what the runner does, a real one is started, on a
// project with a repository of its own. Else the test saves what the runner would.
import { renameSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { answerCommand, claimCommand, sendCommand } from "../src/core/commands.ts";
import { Stage } from "../src/core/contract.ts";
import { type Db, openDb, write } from "../src/core/db/open.ts";
import { saveFeatures } from "../src/core/features.ts";
import { databasePath } from "../src/core/settings.ts";
import { Engine, type Stages } from "../src/runner/loop/engine.ts";
import type { Outcome } from "../src/runner/loop/machine.ts";
import { Fixture, item } from "../src/runner/projects/fixture.ts";
import { type App, test as base } from "./app.ts";
import { addProject, endRun, getStuck, NOT_READY, READY, runnerAnswers } from "./seed.ts";
import { checkLayout } from "./surface-contract.ts";

const test = base.extend<{ db: Db; repository: Fixture }>({
  db: async ({ app }, use) => {
    const db = openDb(databasePath(app.dataDir), "normal");
    await use(db);
    db.close();
  },
  /** The project's repository, for the tests with a real runner. */
  repository: async ({ app }, use) => {
    const repository = new Fixture();
    repository.commit({
      ...item("F1.1"),
      ...item("F1.2"),
      ...item("F1.3", { depends_on: "[F1.2]" }),
    });
    addProject(app.dataDir, repository.origin);
    await use(repository);
    repository.remove();
  },
});

test.describe.configure({ mode: "parallel" });

const RUNNER = "e2e/runner.worker.ts";
const ADDRESS = "/projects/caduceus";
const FUNCTIONS = "**/_serverFn/**";

const main = (page: Page) => page.getByRole("main");
const group = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const row = (page: Page, name: string | RegExp) =>
  group(page, "Ready").getByRole("button", { name });
const start = (page: Page) => page.getByRole("button", { name: "Start", exact: true });
const starting = (page: Page) => page.getByRole("button", { name: "Starting" });
const checkAgain = (page: Page) => page.getByRole("button", { name: "Check again" });
const projectLink = (page: Page) =>
  page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Project" });
const focused = (page: Page) => page.locator(":focus");

const count = (db: Db, table: "runs" | "commands") =>
  db.prepare<[], number>(`SELECT count(*) FROM ${table}`).pluck().get();

/** By the clock of the page. */
const now = (page: Page) => page.evaluate(() => Date.now());

/** Returns once the page waits for the answer, for which it needs the reply to Start. */
async function pressStart(page: Page, press = () => start(page).click()): Promise<void> {
  const asks = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      /_serverFn.*payload=/.test(request.url()) &&
      // Which is in the question for the project.
      !request.url().includes("caduceus"),
  );
  await press();
  await asks;
}

/** The project with one feature that is ready and one that is not, as the runner saves it. */
function fill(app: App, db: Db): void {
  runnerAnswers(db);
  addProject(app.dataDir);
  saveFeatures(db, "caduceus", { features: [READY, NOT_READY] });
}

async function open(app: App, page: Page, address = ADDRESS): Promise<void> {
  await app.start();
  await page.goto(app.url + address);
  await page.waitForLoadState("networkidle");
}

/** Fails when the page was loaded again since. */
async function watchReloads(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  return async () => {
    expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
  };
}

test("Start lands on the run, and Back returns to Project", async ({
  app,
  db,
  page,
  repository: _,
}) => {
  test.setTimeout(60_000);
  const complaints: string[] = [];
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) complaints.push(message.text());
  });
  page.on("pageerror", (error) => complaints.push(String(error)));
  await app.startRunner(RUNNER);
  await open(app, page, "/waiting");
  await projectLink(page).click();
  await expect(page).toHaveURL(app.url + ADDRESS);
  await expect(main(page)).toContainText("Caduceus");
  await expect(group(page, "Ready").getByRole("listitem")).toHaveCount(2);

  await row(page, /^F1\.1/).click();
  await expect(group(page, "Ready")).toContainText("a function");
  await start(page).click();
  await expect(page).toHaveURL(`${app.url}/runs/1`);
  expect(db.prepare("SELECT feature_id, status FROM runs").all()).toEqual([
    { feature_id: "F1.1", status: "running" },
  ]);

  await page.goBack();
  await expect(page).toHaveURL(app.url + ADDRESS);
  await expect(group(page, "Runs")).toContainText("F1.1 Feature F1.1");
  await page.goBack();
  await expect(page).toHaveURL(`${app.url}/waiting`);
  expect(complaints).toEqual([]);
});

test("the Project link on the Project screen adds no step to go back through", async ({
  app,
  db,
  page,
}) => {
  fill(app, db);
  await open(app, page, "/waiting");
  await projectLink(page).click();
  await expect(page).toHaveURL(app.url + ADDRESS);
  await projectLink(page).click();
  await page.waitForLoadState("networkidle");
  await expect(page).toHaveURL(app.url + ADDRESS);
  await page.goBack();
  await expect(page).toHaveURL(`${app.url}/waiting`);
});

test("a refresh that changes the lists shows without a reload", async ({
  app,
  db,
  page,
  repository,
}) => {
  test.setTimeout(60_000);
  await app.startRunner(RUNNER);
  await open(app, page);
  const notReloaded = await watchReloads(page);
  await expect(row(page, /^F1\.2/)).toBeVisible();
  await expect(group(page, "Not ready")).toContainText("F1.3 Feature F1.3");
  await expect(group(page, "Not ready")).toContainText("F1.2");
  // What has the focus goes with the row.
  await row(page, /^F1\.2/).press("Enter");
  await start(page).focus();

  repository.commit(item("F1.2", { status: "done" }));
  sendCommand(db, "refresh");
  await expect(row(page, /^F1\.3/)).toBeVisible();
  await expect(main(page)).not.toContainText("F1.2 Feature");
  await expect(group(page, "Not ready")).toHaveCount(0);
  await expect(focused(page)).toBeVisible();
  await notReloaded();
});

test("a refresh that fails shows the age of the list, until one works again", async ({
  app,
  db,
  page,
  repository,
}) => {
  test.setTimeout(60_000);
  await app.startRunner(RUNNER);
  await open(app, page);
  const notReloaded = await watchReloads(page);
  await expect(row(page, /^F1\.1/)).toBeVisible();
  await expect(checkAgain(page)).toHaveCount(0);

  renameSync(repository.origin, `${repository.origin}-away`);
  write(db, () => db.prepare("UPDATE features SET read_at = read_at - 25 * 60000").run());
  sendCommand(db, "refresh");
  await expect(checkAgain(page)).toBeVisible();
  await expect(main(page)).toContainText("from 25 minutes ago");
  await expect(row(page, /^F1\.1/)).toBeVisible();
  await checkLayout(page, "project");

  await checkAgain(page).press("Enter");
  await expect(main(page)).toContainText("still does not work");
  await expect(checkAgain(page)).toBeFocused();
  await checkLayout(page, "project");

  renameSync(`${repository.origin}-away`, repository.origin);
  await checkAgain(page).press("Enter");
  await expect(checkAgain(page)).toHaveCount(0);
  await expect(main(page)).not.toContainText("minutes ago");
  await expect(row(page, /^F1\.1/)).toBeVisible();
  await expect(focused(page)).toBeVisible();
  await notReloaded();
});

test("the age of a list goes on counting", async ({ app, db, page }) => {
  fill(app, db);
  write(db, () => db.prepare("UPDATE features SET read_at = read_at - 59 * 60000").run());
  saveFeatures(db, "caduceus", { reason: "the repository cannot be reached" });
  await page.clock.install();
  await open(app, page);
  await expect(main(page)).toContainText("from 59 minutes ago");
  await page.clock.fastForward("02:00");
  await expect(main(page)).toContainText("from 1 hour ago");
});

test("what becomes of a run changes Runs and Start without a reload", async ({ app, db, page }) => {
  fill(app, db);
  let ends = (_: Outcome) => {};
  const work = () =>
    new Promise<Outcome>((resolve) => {
      ends = resolve;
    });
  const engine = new Engine(
    db,
    Object.fromEntries(Stage.options.map((stage) => [stage, work])) as unknown as Stages,
    async () => {
      saveFeatures(db, "caduceus", { features: [READY, NOT_READY] });
      return { id: "caduceus", features: [READY] };
    },
  );
  await open(app, page);
  const notReloaded = await watchReloads(page);
  const runs = group(page, "Runs");
  const link = (id: number) => group(page, "Ready").getByRole("link", { name: `Open run ${id}` });
  await expect(runs).toContainText("No runs yet.");
  await row(page, /^F2\.5/).click();
  await start(page).focus();

  await engine.start("caduceus", "F2.5");
  await expect(runs).toContainText("Running");
  await expect(start(page)).toHaveCount(0);
  await expect(link(1)).toBeFocused();

  ends({ kind: "stuck", reason: "the tests need a database" });
  await expect(runs).toContainText("Stuck");
  await expect(runs).toContainText("the tests need a database");
  await expect(link(1)).toBeVisible();

  engine.stop(1);
  await expect(runs).toContainText("Stopped");
  await expect(start(page)).toBeFocused();

  await engine.start("caduceus", "F2.5");
  await expect(link(2)).toBeVisible();
  await expect(runs.getByRole("listitem")).toHaveText([/Run 2.*Running/, /Run 1.*Stopped/]);
  for (const outcome of ["done", "done", "done", "merged"] as const) {
    const before = ends;
    ends({ kind: outcome });
    if (outcome !== "merged") await expect.poll(() => ends !== before).toBe(true);
  }
  await expect(runs.getByRole("listitem")).toHaveText([/Run 2.*Merged/, /Run 1.*Stopped/]);
  await expect(start(page)).toBeVisible();
  await notReloaded();
});

test("pressing Start twice quickly creates one run", async ({ app, db, page, repository: _ }) => {
  test.setTimeout(60_000);
  await app.startRunner(RUNNER);
  await open(app, page);
  const before = count(db, "commands") as number;
  await row(page, /^F1\.1/).click();
  // Both in one turn of the page, before it can show that the first was heard.
  await start(page).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(page).toHaveURL(`${app.url}/runs/1`);
  expect(count(db, "commands")).toBe(before + 1);
  await page.waitForTimeout(1500);
  expect(count(db, "runs")).toBe(1);
});

test("with a run open there is no Start, and the link opens that run", async ({
  app,
  db,
  page,
}) => {
  fill(app, db);
  const id = getStuck(db, "the tests need a database");
  await open(app, page);
  await row(page, /^F2\.5/).click();
  await expect(start(page)).toHaveCount(0);
  await expect(group(page, "Ready")).toContainText("F2.4 Invitations can be sent again");
  await checkLayout(page, "project");
  await group(page, "Ready")
    .getByRole("link", { name: `Open run ${id}` })
    .click();
  await expect(page).toHaveURL(`${app.url}/runs/${id}`);
});

test("with the runner off, Start gives up after 15 seconds, and nothing starts later", async ({
  app,
  db,
  page,
  repository: _,
}) => {
  test.setTimeout(90_000);
  // The list is from before the runner went off.
  await app.startRunner(RUNNER);
  await page.clock.install();
  await open(app, page);
  await expect(row(page, /^F1\.1/)).toBeVisible();
  await app.killRunner();
  await row(page, /^F1\.1/).click();
  const before = await now(page);
  await pressStart(page, () => start(page).press("Enter"));
  await expect(starting(page)).toBeVisible();
  await expect(starting(page)).toBeFocused();
  const after = await now(page);
  let takesBack = 0;
  page.on("request", (request) => {
    if (request.method() === "POST") takesBack++;
  });
  // The page's clock stands still in between, however long this takes here.
  await page.clock.pauseAt(before + 14_900);
  await expect(starting(page)).toBeVisible();
  expect(takesBack).toBe(0);
  await page.clock.runFor(after + 15_000 - (before + 14_900));
  await expect.poll(() => takesBack).toBe(1);
  await page.clock.resume();
  const says = group(page, "Ready").getByText("The runner is not answering");
  await expect(says).toBeVisible();
  await expect(start(page)).toBeFocused();
  await checkLayout(page, "project");

  await app.startRunner(RUNNER);
  await page.waitForTimeout(3000);
  expect(count(db, "runs")).toBe(0);
  await expect(page).toHaveURL(app.url + ADDRESS);

  await start(page).click();
  await expect(page).toHaveURL(`${app.url}/runs/1`);
});

test("a runner that claimed the command just before is waited for", async ({ app, db, page }) => {
  test.setTimeout(60_000);
  fill(app, db);
  await page.clock.install();
  await open(app, page);
  await row(page, /^F2\.5/).click();
  const before = await now(page);
  await pressStart(page);
  // The page's clock stands still until the command is claimed, however long that takes here.
  await page.clock.pauseAt(before + 14_000);
  const command = claimCommand(db);
  expect(command).toMatchObject({
    kind: "start",
    payload: { projectId: "caduceus", featureId: "F2.5" },
  });
  await page.clock.resume();
  await expect(group(page, "Ready")).toContainText("longer than usual");
  await expect(starting(page)).toBeVisible();
  await expect(main(page)).not.toContainText("nothing was started");
  const id = getStuck(db, "a run");
  answerCommand(db, command?.id as number, { ok: true, result: { id } });
  await expect(page).toHaveURL(`${app.url}/runs/${id}`);
});

test("a withdrawal whose reply is lost is asked again", async ({ app, db, page }) => {
  test.setTimeout(60_000);
  fill(app, db);
  await open(app, page);
  await row(page, /^F2\.5/).click();
  await start(page).click();
  await expect(starting(page)).toBeVisible();
  let lost = 0;
  await page.route(FUNCTIONS, async (route) => {
    if (route.request().method() !== "POST" || lost > 0) return route.fallback();
    lost++;
    await route.fetch();
    await route.abort();
  });
  await expect(main(page)).toContainText("nothing was started", { timeout: 25_000 });
  expect(lost).toBe(1);

  // Beside a run that another device started, it would be misleading.
  getStuck(db, "a run");
  await expect(group(page, "Ready").getByRole("link", { name: "Open run 1" })).toBeVisible();
  await expect(main(page)).not.toContainText("nothing was started");
});

test("a Start whose reply is lost says so and can be pressed again", async ({ app, db, page }) => {
  fill(app, db);
  await open(app, page);
  await row(page, /^F2\.5/).click();
  await page.route(FUNCTIONS, (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  await start(page).press("Enter");
  await expect(group(page, "Ready")).toContainText("No reply came");
  await expect(start(page)).toBeFocused();
});

/** Ways in which a press on Start brings the owner to no run. */
const IN_VAIN: Record<string, (db: Db, page: Page) => Promise<void>> = {
  "whose reply was lost": async (_, page) => {
    await page.route(FUNCTIONS, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fetch();
      await route.abort();
    });
    await start(page).click();
    await expect(group(page, "Ready")).toContainText("No reply came");
  },
  "that the runner did not answer": async (_, page) => {
    await pressStart(page);
    await page.clock.fastForward("00:15");
    await expect(group(page, "Ready")).toContainText("nothing was started");
  },
  "that the runner refused": async (db, page) => {
    await start(page).click();
    await expect.poll(() => count(db, "commands")).toBe(1);
    const reason = "run 1 is still open: F2.5";
    answerCommand(db, claimCommand(db)?.id as number, { ok: false, reason });
    await expect(group(page, "Ready")).toContainText(reason);
  },
};

for (const [name, press] of Object.entries(IN_VAIN)) {
  test(`after a Start ${name}, a feature that merges leaves Ready`, async ({ app, db, page }) => {
    fill(app, db);
    await page.clock.install();
    await open(app, page);
    await row(page, /^F2\.5/).click();
    await press(db, page);

    const id = getStuck(db, "a run", "F2.5");
    await expect(group(page, "Ready").getByRole("link", { name: `Open run ${id}` })).toBeVisible();
    endRun(db, id, "merged");
    const renewal = { ...NOT_READY, group: "ready", reason: null } as const;
    saveFeatures(db, "caduceus", { features: [{ ...READY, group: "done" }, renewal] });
    await expect(row(page, /^F2\.6/)).toBeVisible();
    await expect(group(page, "Runs")).toContainText("Merged");
    await expect(row(page, /^F2\.5/)).toHaveCount(0);
    await expect(main(page)).not.toContainText("No reply came");
  });
}

test("what is said of a lost reply does not come back after a run", async ({ app, db, page }) => {
  fill(app, db);
  await page.clock.install();
  await open(app, page);
  await row(page, /^F2\.5/).click();
  await IN_VAIN["whose reply was lost"]?.(db, page);
  const id = getStuck(db, "a run", "F2.5");
  await expect(group(page, "Ready").getByRole("link", { name: `Open run ${id}` })).toBeVisible();
  endRun(db, id, "stopped");
  await expect(start(page)).toBeVisible();
  await expect(main(page)).not.toContainText("No reply came");
});

/** Presses Start, and holds back the request that takes the command back 15 seconds later. */
async function startOnSilentConnection(app: App, db: Db, page: Page): Promise<void> {
  fill(app, db);
  await page.clock.install();
  await open(app, page);
  await row(page, /^F2\.5/).click();
  await pressStart(page);
  let held = 0;
  await page.route(FUNCTIONS, (route) => {
    if (route.request().method() !== "POST" || held > 0) return route.fallback();
    held++;
  });
  await page.clock.fastForward("00:15");
  await expect.poll(() => held).toBe(1);
}

test("an answer is heard while a withdrawal hangs", async ({ app, db, page }) => {
  await startOnSilentConnection(app, db, page);
  const command = claimCommand(db);
  const id = getStuck(db, "a run", "F2.5");
  answerCommand(db, command?.id as number, { ok: true, result: { id } });
  await expect(page).toHaveURL(`${app.url}/runs/${id}`);
});

test("a withdrawal that hangs is given up and asked again", async ({ app, db, page }) => {
  await startOnSilentConnection(app, db, page);
  await page.clock.fastForward("00:15");
  await expect(group(page, "Ready")).toContainText("nothing was started");
});

test("leaving the page while a run starts does not bring the owner to it", async ({
  app,
  db,
  page,
}) => {
  fill(app, db);
  await open(app, page);
  await row(page, /^F2\.5/).click();
  await start(page).click();
  await expect.poll(() => count(db, "commands")).toBe(1);
  await page.getByRole("link", { name: /^Waiting/ }).click();
  await expect(page).toHaveURL(`${app.url}/waiting`);
  const command = claimCommand(db);
  const id = getStuck(db, "a run");
  answerCommand(db, command?.id as number, { ok: true, result: { id } });
  await expect(main(page)).toContainText("F2.4");
  await page.waitForTimeout(1000);
  await expect(page).toHaveURL(`${app.url}/waiting`);
});

/**
 * Presses Start and has the owner `leave`. The run starts while the next screen is still being read,
 * with the Project screen in sight. Returns the run's id once the page has heard of it.
 */
async function startWhileLeaving(
  db: Db,
  page: Page,
  leave: () => Promise<unknown>,
): Promise<number> {
  await row(page, /^F2\.5/).click();
  await pressStart(page);
  let release = () => {};
  const released = new Promise<void>((done) => {
    release = done;
  });
  let held = 0;
  // What a screen reads on the way in has no payload. The question for the answer has one.
  await page.route(FUNCTIONS, async (route) => {
    const request = route.request();
    if (request.method() === "GET" && !request.url().includes("payload=")) {
      held++;
      await released;
    }
    await route.fallback();
  });
  // The page's clock stands still, or "Loading" would take the place of the Project screen.
  await page.clock.pauseAt((await now(page)) + 1000);
  await leave();
  await expect.poll(() => held).toBeGreaterThan(0);
  const command = claimCommand(db);
  const id = getStuck(db, "a run", "F2.5");
  answerCommand(db, command?.id as number, { ok: true, result: { id } });
  await expect
    .poll(async () => {
      await page.clock.runFor(20);
      return starting(page).count();
    })
    .toBe(0);
  await expect(row(page, /^F2\.5/)).toBeVisible();
  release();
  await page.clock.resume();
  return id;
}

const WAYS_OUT: Record<string, (page: Page) => Promise<unknown>> = {
  "a link": (page) => page.getByRole("link", { name: /^Waiting/ }).click(),
  Back: (page) => page.goBack(),
};

for (const [name, leave] of Object.entries(WAYS_OUT)) {
  test(`a run that starts while ${name} still leads to another screen does not bring the owner to it`, async ({
    app,
    db,
    page,
  }) => {
    fill(app, db);
    await page.clock.install();
    await open(app, page, "/waiting");
    await projectLink(page).click();
    await expect(page).toHaveURL(app.url + ADDRESS);
    await startWhileLeaving(db, page, () => leave(page));
    await expect(main(page).getByRole("heading", { name: "Waiting" })).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(page).toHaveURL(`${app.url}/waiting`);
  });
}

test("a run that starts while the Project link is followed does not hold its feature under Ready", async ({
  app,
  db,
  page,
}) => {
  fill(app, db);
  await page.clock.install();
  await open(app, page);
  const id = await startWhileLeaving(db, page, () => projectLink(page).click());
  await expect(page).toHaveURL(app.url + ADDRESS);
  await expect(group(page, "Ready").getByRole("link", { name: `Open run ${id}` })).toBeVisible();

  endRun(db, id, "merged");
  saveFeatures(db, "caduceus", { features: [{ ...READY, group: "done" }, NOT_READY] });
  await expect(main(page)).toContainText("No feature is ready to build.");
});

test("a refused start shows the reason beside the button, and the row stays open", async ({
  app,
  db,
  page,
  repository,
}) => {
  test.setTimeout(60_000);
  await app.startRunner(RUNNER);
  await open(app, page);
  await row(page, /^F1\.2/).click();
  // The runner looks again before it starts, and finds what the page cannot know yet.
  repository.commit(item("F1.2", { status: "blocked" }));
  await start(page).press("Enter");
  const ready = group(page, "Ready");
  await expect(ready).toContainText("F1.2 is not ready");
  await expect(start(page)).toBeFocused();
  await expect(row(page, /^F1\.2/)).toHaveAttribute("aria-expanded", "true");
  await expect(ready).toContainText("a function");
  // Also after the page has the new list, where it is not ready.
  await expect(group(page, "Not ready").getByRole("listitem")).toHaveCount(1);
  await expect(ready).toContainText("F1.2 is not ready");
  await checkLayout(page, "project");
  expect(count(db, "runs")).toBe(0);

  await row(page, /^F1\.2/).press("Enter");
  await expect(row(page, /^F1\.2/)).toHaveCount(0);
  await expect(group(page, "Not ready").getByRole("listitem")).toHaveCount(2);
  await expect(focused(page)).toBeVisible();
});

test("a feature that was refused as not ready leaves Ready once a list has it as done", async ({
  app,
  db,
  page,
  repository,
}) => {
  test.setTimeout(60_000);
  await app.startRunner(RUNNER);
  await open(app, page);
  await row(page, /^F1\.2/).click();
  repository.commit(item("F1.2", { status: "blocked" }));
  await start(page).click();
  await expect(group(page, "Ready")).toContainText("F1.2 is not ready");

  repository.commit(item("F1.2", { status: "done" }));
  sendCommand(db, "refresh");
  await expect(row(page, /^F1\.3/)).toBeVisible();
  await expect(main(page)).not.toContainText("F1.2 Feature");

  // What was said of the press is not said again when the feature is ready once more.
  repository.commit(item("F1.2"));
  sendCommand(db, "refresh");
  await expect(row(page, /^F1\.2/)).toBeVisible();
  await expect(main(page)).not.toContainText("Not started");
});

test("a feature that was refused as done keeps its row until that is closed", async ({
  app,
  db,
  page,
  repository,
}) => {
  test.setTimeout(60_000);
  await app.startRunner(RUNNER);
  await open(app, page);
  await row(page, /^F1\.2/).click();
  repository.commit(item("F1.2", { status: "done" }));
  await start(page).click();
  const ready = group(page, "Ready");
  await expect(ready).toContainText("F1.2 is done already");
  await expect(row(page, /^F1\.3/)).toBeVisible();

  repository.commit(item("F1.4"));
  sendCommand(db, "refresh");
  await expect(row(page, /^F1\.4/)).toBeVisible();
  await expect(row(page, /^F1\.2/)).toHaveAttribute("aria-expanded", "true");
  await expect(ready).toContainText("F1.2 is done already");

  await row(page, /^F1\.4/).click();
  await expect(row(page, /^F1\.2/)).toHaveCount(0);
  await expect(main(page)).not.toContainText("F1.2 is done already");
});

test("a feature that the project does not have any more keeps its row, until a list has it as done", async ({
  app,
  db,
  page,
}) => {
  fill(app, db);
  await open(app, page);
  await row(page, /^F2\.5/).click();
  await start(page).click();
  await expect.poll(() => count(db, "commands")).toBe(1);
  const reason = "caduceus has no feature F2.5";
  const id = claimCommand(db)?.id as number;
  answerCommand(db, id, { ok: false, reason, feature: "missing" });
  await expect(group(page, "Ready")).toContainText(reason);
  saveFeatures(db, "caduceus", { features: [{ ...NOT_READY, reason: "was put off" }] });
  await expect(group(page, "Not ready")).toContainText("was put off");
  await expect(group(page, "Ready")).toContainText(reason);

  saveFeatures(db, "caduceus", { features: [{ ...READY, group: "done" }, NOT_READY] });
  await expect(main(page)).toContainText("No feature is ready to build.");
  await expect(main(page)).not.toContainText(reason);
});

/** Refusals that are not about the feature. Each returns once the page shows the reason. */
const NOT_ABOUT_IT: Record<string, (db: Db, page: Page, repository: Fixture) => Promise<void>> = {
  "the repository could not be reached": async (_, page, repository) => {
    renameSync(repository.origin, `${repository.origin}-away`);
    await start(page).click();
    await expect(group(page, "Ready")).toContainText("Not started: ");
    renameSync(`${repository.origin}-away`, repository.origin);
  },
  "a run was still open": async (db, page) => {
    // The page does not hear of the run, or it would not offer Start.
    const { lastInsertRowid: id } = write(db, () =>
      db
        .prepare(
          `INSERT INTO runs
             (project_id, feature_id, feature_title, feature_body, stage, status, reason, started_at)
           VALUES ('caduceus', 'F1.1', 'Feature F1.1', '', 'build', 'stuck', 'a reason', ?)`,
        )
        .run(Date.now()),
    );
    await start(page).click();
    await expect(group(page, "Ready")).toContainText(`Not started: run ${id} is still open`);
    endRun(db, Number(id), "stopped");
  },
};

for (const [name, refuse] of Object.entries(NOT_ABOUT_IT)) {
  test(`after a Start refused because ${name}, a new list decides alone`, async ({
    app,
    db,
    page,
    repository,
  }) => {
    test.setTimeout(90_000);
    await app.startRunner(RUNNER);
    await open(app, page);
    const ready = group(page, "Ready");
    await row(page, /^F1\.2/).click();
    await refuse(db, page, repository);
    await expect(row(page, /^F1\.2/)).toHaveAttribute("aria-expanded", "true");

    // Not ready any more: with the reason from the list, and without what was said of the press.
    repository.commit(item("F1.2", { depends_on: "[F1.1]" }));
    sendCommand(db, "refresh");
    const notReady = group(page, "Not ready").getByRole("listitem");
    await expect(notReady).toHaveText([/^F1\.2.*F1\.1/, /^F1\.3.*F1\.2/]);
    await expect(row(page, /^F1\.2/)).toHaveCount(0);
    await expect(main(page)).not.toContainText("Not started");

    repository.commit(item("F1.2"));
    sendCommand(db, "refresh");
    await expect(row(page, /^F1\.2/)).toBeVisible();
    await expect(main(page)).not.toContainText("Not started");

    // Done, though no run of Dawnshift merged it.
    await refuse(db, page, repository);
    repository.commit(item("F1.2", { status: "done" }));
    sendCommand(db, "refresh");
    await expect(row(page, /^F1\.3/)).toBeVisible();
    await expect(ready).not.toContainText("F1.2");
    await expect(main(page)).not.toContainText("Not started");
  });
}

test("what had the focus goes while the owner is in another tab, and the focus is there again", async ({
  app,
  db,
  page,
  context,
}) => {
  fill(app, db);
  await open(app, page);
  await row(page, /^F2\.5/).press("Enter");
  await start(page).focus();
  // Else Playwright has the page believe that it always has the focus.
  const devtools = await context.newCDPSession(page);
  await devtools.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  const hasFocus = () => page.evaluate(() => document.hasFocus());
  await page.bringToFront();
  await expect.poll(hasFocus).toBe(true);
  await expect(start(page)).toBeFocused();

  const other = await context.newPage();
  await other.bringToFront();
  await expect.poll(hasFocus).toBe(false);
  const renewal = { ...NOT_READY, group: "ready", reason: null } as const;
  saveFeatures(db, "caduceus", { features: [{ ...READY, group: "done" }, renewal] });
  await expect(row(page, /^F2\.6/)).toHaveCount(1);
  await expect(row(page, /^F2\.5/)).toHaveCount(0);

  await page.bringToFront();
  await expect.poll(hasFocus).toBe(true);
  await expect(focused(page)).toBeVisible();
});

test("an open row shows what the feature is, one at a time", async ({ app, db, page }) => {
  fill(app, db);
  const long = "x".repeat(120);
  const other = { ...READY, id: "F2.7", title: `A ${long} title`, body: `Plain ${long}.\n` };
  saveFeatures(db, "caduceus", { features: [READY, other, NOT_READY] });
  await open(app, page);
  await row(page, /^F2\.5/).click();
  const ready = group(page, "Ready");
  await expect(ready).toContainText("Asked for by two clinics.");
  await expect(ready.getByRole("heading", { name: "Acceptance" })).toBeVisible();
  await expect(ready).toContainText("internal/invites/, and the email that goes out.");
  await expect(ready).not.toContainText("**");
  await expect(ready).not.toContainText("status: todo");
  await checkLayout(page, "project");

  await row(page, /^F2\.7/).click();
  await expect(ready).toContainText(`Plain ${long}.`);
  await expect(ready).not.toContainText("Asked for by two clinics.");
  await expect(start(page)).toHaveCount(1);
  await checkLayout(page, "project");
  await expect(group(page, "Not ready")).toContainText("waits for F2.5");
});

test("nothing ready, no list, no project and a wrong address each say so", async ({
  app,
  db,
  page,
}) => {
  runnerAnswers(db);
  await open(app, page, "/projects");
  await expect(main(page)).toContainText("No project is set up yet.");

  addProject(app.dataDir);
  await page.reload();
  await expect(page).toHaveURL(app.url + ADDRESS);
  await expect(main(page)).toContainText("have not been read yet");
  await expect(main(page)).not.toContainText("ready to build");
  await page.waitForLoadState("networkidle");

  saveFeatures(db, "caduceus", { reason: "the repository cannot be reached" });
  await expect(main(page)).toContainText("could not be read");
  await expect(main(page)).toContainText("the repository cannot be reached");
  await expect(main(page)).not.toContainText("ago");
  await expect(main(page)).not.toContainText("ready to build");
  await checkLayout(page, "project");

  saveFeatures(db, "caduceus", { features: [NOT_READY] });
  await expect(main(page)).toContainText("No feature is ready to build.");
  await expect(checkAgain(page)).toHaveCount(0);

  await page.goto(`${app.url}/projects/other`);
  await expect(main(page)).toContainText("There is no project at this address.");
  await page.getByRole("link", { name: "Open the project" }).click();
  await expect(page).toHaveURL(app.url + ADDRESS);
});

test("a page that cannot read again keeps what it has and offers Retry", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  fill(app, db);
  await open(app, page);
  let fails = true;
  await page.route(FUNCTIONS, (route) =>
    fails ? route.fulfill({ status: 500 }) : route.fallback(),
  );
  saveFeatures(db, "caduceus", { features: [READY] });
  const unread = main(page).getByText("This page could not be read again.");
  await expect(unread).toBeVisible({ timeout: 20_000 });
  await expect(row(page, /^F2\.5/)).toBeVisible();
  fails = false;
  await main(page).getByRole("button", { name: "Retry" }).press("Enter");
  await expect(unread).toHaveCount(0);
  await expect(group(page, "Not ready")).toHaveCount(0);
  await expect(focused(page)).toBeVisible();
});
