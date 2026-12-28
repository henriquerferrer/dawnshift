// The Waiting screen, with a question in the database as the runner saves it. No runner is started:
// the tests send and close through the functions that the runner uses.
import { expect, type Page } from "@playwright/test";
import type { Question } from "../src/core/contract.ts";
import { type Db, openDb, write } from "../src/core/db/open.ts";
import { answerQuestion, undoAnswer } from "../src/core/questions.ts";
import { databasePath } from "../src/core/settings.ts";
import { closeQuestion, sendAnswer } from "../src/runner/questions.ts";
import { type App, test as base } from "./app.ts";
import { ask, getStuck, INVITES, runnerAnswers } from "./seed.ts";
import { checkLayout } from "./surface-contract.ts";

const test = base.extend<{ db: Db }>({
  db: async ({ app }, use) => {
    const db = openDb(databasePath(app.dataDir), "normal");
    runnerAnswers(db);
    await use(db);
    db.close();
  },
});

test.describe.configure({ mode: "parallel" });

/** The run of a new database's first question. */
const RUN = 1;
const RECOMMENDED = "Yes, edit the test (Recommended)";

const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string | RegExp) => main(page).getByRole("button", { name });
const recommended = (page: Page) => button(page, /^Yes, edit the test/);
const undo = (page: Page) => button(page, "Undo");
const own = (page: Page) => button(page, "Write my own answer");
const field = (page: Page) => page.getByRole("textbox", { name: "Your own answer" });
const nothing = (page: Page) => main(page).getByText("Nothing needs you right now.");
const inNavigation = (page: Page) =>
  page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Waiting/ });
const focused = (page: Page) => page.locator(":focus");

const savedAnswer = (db: Db) =>
  db.prepare<[], string | null>("SELECT answer FROM questions ORDER BY id DESC").pluck().get();

async function open(app: App, page: Page, address = "/waiting"): Promise<void> {
  await app.start();
  await page.goto(app.url + address);
  await page.waitForLoadState("networkidle");
}

/** Keeps the page from hearing of changes, as when they come at the moment of a tap. */
const deafen = (page: Page) => page.route("**/api/events", () => {});

/** Sends the answer when it is due, as the runner's loop does. */
async function sendWhenDue(db: Db): Promise<void> {
  await expect
    .poll(
      () => {
        let sent = false;
        sendAnswer(db, RUN, () => {
          sent = true;
          db.prepare("UPDATE runs SET status = 'running' WHERE id = ?").run(RUN);
        });
        return sent;
      },
      { timeout: 15_000, intervals: [200] },
    )
    .toBe(true);
}

test("one tap on the recommended answer sends it, and then the card goes", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  const complaints: string[] = [];
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) complaints.push(message.text());
  });
  page.on("pageerror", (error) => complaints.push(String(error)));
  ask(db);
  await open(app, page);
  const card = main(page);
  await expect(card).toContainText("caduceus");
  await expect(card).toContainText("F2.4 Invitations can be sent again");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(INVITES.text);
  await expect(card).toContainText("paused");
  for (const { description } of INVITES.options) await expect(card).toContainText(description);
  await expect(button(page, /Recommended/)).toHaveCount(1);
  await expect(recommended(page)).toContainText("Recommended");
  await expect(card).not.toContainText("(Recommended)");
  await expect(inNavigation(page)).toHaveText(/^Waiting\s*1$/);

  await recommended(page).click();
  await expect(undo(page)).toBeVisible();
  await expect(card).toContainText("Yes, edit the test");
  await expect(card).toContainText("Continuing in a few seconds");
  await expect(card).not.toContainText("(Recommended)");
  await expect(own(page)).toHaveCount(0);
  await expect(inNavigation(page)).toHaveText(/^Waiting\s*1$/);
  // The agent is told the label as it wrote it.
  expect(savedAnswer(db)).toBe(RECOMMENDED);

  await sendWhenDue(db);
  await expect(nothing(page)).toBeVisible();
  await expect(undo(page)).toHaveCount(0);
  await expect(inNavigation(page)).toHaveText(/^Waiting\s*$/);
  await expect(page).toHaveURL(`${app.url}/waiting`);
  // What had the focus went with the card.
  await expect(focused(page)).toBeVisible();
  expect(complaints).toEqual([]);
});

test("Undo brings the answers back, with the focus on the first", async ({ app, db, page }) => {
  ask(db);
  await open(app, page);
  await button(page, /^Drop the index/).press("Enter");
  await expect(main(page)).toContainText("Drop the index");
  // The focus stays in the card, and not on Undo, where a key held down would press it.
  await expect(focused(page)).toBeVisible();
  await expect(undo(page)).not.toBeFocused();
  await page.keyboard.press("Tab");
  await expect(undo(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(undo(page)).toHaveCount(0);
  await expect(recommended(page)).toBeFocused();
  await expect(main(page).getByRole("button")).toHaveCount(INVITES.options.length + 1);
  expect(await main(page).getByRole("button").first().innerText()).toContain("Yes, edit the test");
  expect(savedAnswer(db)).toBeNull();
});

test("an answer in the owner's own words is sent as typed, and is there again after Undo", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  ask(db);
  await open(app, page);
  await own(page).press("Enter");
  await expect(field(page)).toBeFocused();
  await field(page).fill("Use two addresses.\n\nThe index stays.");
  await button(page, "Send").click();
  await expect(main(page)).toContainText("The index stays.");
  await expect(undo(page)).toBeVisible();
  expect(savedAnswer(db)).toBe("Use two addresses.\n\nThe index stays.");
  await undo(page).click();
  await expect(recommended(page)).toBeFocused();
  await expect(field(page)).toHaveValue("Use two addresses.\n\nThe index stays.");

  // Once it is sent on, nothing of it is left to look after.
  await button(page, "Send").click();
  await expect(undo(page)).toBeVisible();
  await sendWhenDue(db);
  await expect(nothing(page)).toBeVisible();
  await expect(main(page)).not.toContainText("The index stays.");
});

test("an answer that is empty, too long or not received stays in the field with the reason", async ({
  app,
  db,
  page,
}) => {
  ask(db);
  await open(app, page);
  await own(page).click();
  await button(page, "Send").click();
  await expect(field(page)).toHaveAccessibleDescription(/Write an answer first/);

  const long = "x".repeat(2001);
  await field(page).fill(long);
  await button(page, "Send").click();
  await expect(field(page)).toHaveAccessibleDescription(/2,000 characters.*2,001/);
  await expect(field(page)).toHaveValue(long);

  await field(page).fill("Use two addresses.");
  await page.route("**/_serverFn/**", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  await button(page, "Send").press("Enter");
  await expect(field(page)).toHaveAccessibleDescription(/was not saved/);
  await expect(field(page)).toHaveValue("Use two addresses.");
  await expect(focused(page)).toBeVisible();
  await checkLayout(page, "waiting");
  // A tap on an option that fails says so too, and leaves the text alone.
  await recommended(page).click();
  await expect(main(page).getByRole("status").filter({ hasText: "was not saved" })).toBeVisible();
  await expect(field(page)).toHaveValue("Use two addresses.");
  expect(savedAnswer(db)).toBeNull();

  await page.unroute("**/_serverFn/**");
  await button(page, "Send").click();
  await expect(undo(page)).toBeVisible();
  expect(savedAnswer(db)).toBe("Use two addresses.");
});

test("a question that was answered on another device shows that answer", async ({
  app,
  db,
  page,
}) => {
  const id = ask(db);
  await open(app, page);
  answerQuestion(db, { id, option: "Drop the index" });
  await expect(undo(page)).toBeVisible();
  await expect(main(page)).toContainText("Drop the index");
  undoAnswer(db, id);
  await expect(recommended(page)).toBeVisible();
  // Nobody touched this page, so its focus is left where it was.
  await expect(focused(page)).toHaveCount(0);
});

test("an answer that comes second is refused with the one that won, and the text is kept", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  const id = ask(db);
  await deafen(page);
  await app.start();
  await page.goto(`${app.url}/waiting`);
  await own(page).click();
  await field(page).fill("Use two addresses.");
  answerQuestion(db, { id, option: "Drop the index" });
  await button(page, "Send").click();
  await expect(main(page)).toContainText("Already answered");
  await expect(main(page)).toContainText("Drop the index");
  expect(savedAnswer(db)).toBe("Drop the index");
  await undo(page).click();
  await expect(field(page)).toHaveValue("Use two addresses.");

  // This time the winning answer has been sent, so the question is no longer in the list.
  answerQuestion(db, { id, option: "Drop the index" });
  await sendWhenDue(db);
  await button(page, "Send").click();
  await expect(main(page)).toContainText("Already answered");
  await expect(main(page)).toContainText("Drop the index");
  await expect(main(page)).toContainText("Use two addresses.");
});

test("a stopped run closes its question, and the text that was typed stays", async ({
  app,
  db,
  page,
}) => {
  ask(db);
  await deafen(page);
  await app.start();
  await page.goto(`${app.url}/waiting`);
  await own(page).click();
  await field(page).fill("Use two addresses.");
  closeQuestion(db, RUN);
  await button(page, "Send").press("Enter");
  await expect(main(page)).toContainText("The run was stopped");
  await expect(main(page)).toContainText("Use two addresses.");
  await expect(focused(page)).toBeVisible();
  await checkLayout(page, "waiting");
  await button(page, "Close").press("Enter");
  await expect(nothing(page)).toBeVisible();
  await expect(focused(page)).toBeVisible();
});

test("a question that goes while its answer is being typed leaves the text", async ({
  app,
  db,
  page,
}) => {
  ask(db);
  await open(app, page);
  await own(page).click();
  await field(page).fill("Use two addresses.");
  closeQuestion(db, RUN);
  await expect(main(page)).toContainText("no longer open");
  await expect(main(page)).toContainText("Use two addresses.");
  await expect(inNavigation(page)).toHaveText(/^Waiting\s*$/);
  await expect(focused(page)).toBeVisible();
});

test("Undo that comes too late says so", async ({ app, db, page }) => {
  ask(db);
  await open(app, page);
  await recommended(page).click();
  await expect(undo(page)).toBeVisible();
  write(db, () => db.prepare("UPDATE questions SET send_at = 1").run());
  await undo(page).press("Enter");
  await expect(main(page)).toContainText("too late to undo");
  await expect(undo(page)).toHaveCount(0);
  await expect(focused(page)).toBeVisible();
});

test("an answer that nobody sends on stops offering Undo", async ({ app, db, page }) => {
  ask(db);
  await open(app, page);
  await recommended(page).click();
  await undo(page).focus();
  await expect(main(page)).toContainText("Your answer is saved", { timeout: 20_000 });
  await expect(main(page)).toContainText("Yes, edit the test");
  await expect(undo(page)).toHaveCount(0);
  await expect(focused(page)).toBeVisible();
});

test("without a recommended option no button carries the label", async ({ app, db, page }) => {
  ask(db, {
    text: "Tea or coffee?",
    options: [
      { label: "Tea", description: "Hot" },
      { label: "Coffee", description: "" },
    ],
  });
  await open(app, page);
  await expect(main(page).getByRole("button")).toHaveCount(3);
  await expect(main(page)).not.toContainText("Recommended");
});

test("the longest question works at 360px with nothing cut off", async ({ app, db, page }) => {
  const words = (length: number, start: string) =>
    `${start} ${"invitations sent twice keep the newest link ".repeat(9)}`.slice(0, length - 1);
  const longest: Question = {
    text: `${words(300, "May")}?`,
    options: ["One", "Two", "Three"].map((start) => ({
      label: `${words(80, start)}.`,
      description: `${words(200, start)}!`,
    })),
  };
  // One word, which has no place to break.
  longest.options.push({ label: "W".repeat(80), description: "" });
  expect([longest.text, ...longest.options.map(({ label }) => label)].map((t) => t.length)).toEqual(
    [300, 80, 80, 80, 80],
  );
  ask(db, longest);
  await page.setViewportSize({ width: 360, height: 740 });
  await open(app, page);
  await own(page).click();
  await checkLayout(page, "waiting");
  await page.setViewportSize({ width: 360, height: 740 });

  for (const text of [longest.text, ...longest.options.flatMap((o) => [o.label, o.description])]) {
    if (text) await expect(main(page).getByText(text, { exact: true })).toBeVisible();
  }
  const cutOff = await main(page).evaluate((element) =>
    [...element.querySelectorAll("*:not(svg, svg *)")]
      .filter((part) => {
        const { left, right } = part.getBoundingClientRect();
        const clips = getComputedStyle(part).overflowX !== "visible" && part.tagName !== "TEXTAREA";
        const hidden = part.classList.contains("sr-only");
        return (
          !hidden &&
          (left < 0 ||
            right > innerWidth ||
            clips ||
            (part.scrollWidth > part.clientWidth + 1 && part.clientWidth > 0))
        );
      })
      .map((part) => part.outerHTML.slice(0, 200)),
  );
  expect(cutOff).toEqual([]);

  await button(page, "W".repeat(80)).click();
  await expect(undo(page)).toBeInViewport();
  expect(savedAnswer(db)).toBe("W".repeat(80));
  await checkLayout(page, "waiting");
});

test("a run that got stuck is there with its reason, and leads to the run", async ({
  app,
  db,
  page,
}) => {
  await open(app, page);
  await expect(nothing(page)).toBeVisible();
  const reason = "The checks failed three times: the invite test finds two invites.";
  const run = getStuck(db, reason);
  const row = main(page).getByRole("link", { name: /F2\.4 Invitations can be sent again/ });
  await expect(row).toContainText(reason);
  await expect(row).toContainText("Stuck");
  await expect(inNavigation(page)).toHaveText(/^Waiting\s*1$/);
  await checkLayout(page, "waiting");
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  await row.click();
  await expect(page).toHaveURL(`${app.url}/runs/${run}`);
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
  // The count is on the other screens too.
  await expect(inNavigation(page)).toHaveText(/^Waiting\s*1$/);
  await page.goBack();
  await expect(row).toBeVisible();
});

test("with nothing waiting, a link leads to the Project screen", async ({ app, page }) => {
  await open(app, page);
  await expect(nothing(page)).toBeVisible();
  await main(page).getByRole("link", { name: "Open the project" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Project");
});

test("when it cannot be read again, it says so and keeps what it showed", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  await open(app, page);
  let fails = true;
  await page.route("**/_serverFn/**", (route) =>
    fails ? route.fulfill({ status: 500 }) : route.fallback(),
  );
  ask(db);
  // The page tries a few times before it gives up.
  const unread = main(page).getByText("What waits for you could not be read.");
  await expect(unread).toBeVisible({ timeout: 20_000 });
  await expect(nothing(page)).toBeVisible();
  await checkLayout(page, "waiting");
  fails = false;
  await button(page, "Retry").press("Enter");
  await expect(unread).toBeHidden();
  await expect(recommended(page)).toBeVisible();
  await expect(focused(page)).toBeVisible();
});
