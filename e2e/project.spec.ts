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
import { addProject, getStuck, NOT_READY, READY, runnerAnswers } from "./seed.ts";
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
    async () => ({ id: "caduceus", features: [READY] }),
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
  await open(app, page);
  await expect(row(page, /^F1\.1/)).toBeVisible();
  await app.killRunner();
  await row(page, /^F1\.1/).click();
  await start(page).press("Enter");
  const pressed = Date.now();
  await expect(starting(page)).toBeVisible();
  await expect(starting(page)).toBeFocused();
  await page.waitForTimeout(12_000);
  await expect(starting(page)).toBeVisible();
  const says = group(page, "Ready").getByText("The runner is not answering");
  await expect(says).toBeVisible({ timeout: 5000 });
  expect(Date.now() - pressed).toBeLessThan(16_500);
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
  await open(app, page);
  await row(page, /^F2\.5/).click();
  await start(page).click();
  await page.waitForTimeout(13_000);
  const command = claimCommand(db);
  expect(command).toMatchObject({
    kind: "start",
    payload: { projectId: "caduceus", featureId: "F2.5" },
  });
  await expect(group(page, "Ready")).toContainText("longer than usual", { timeout: 5000 });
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
