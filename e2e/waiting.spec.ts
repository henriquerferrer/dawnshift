// The Waiting screen, with a question in the database as the runner saves it. No runner is started:
// the tests send and close through the functions that the runner uses.
import { expect, type Page, type Route } from "@playwright/test";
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

const FUNCTIONS = "**/_serverFn/**";

/** Lets reads of the list fail, while answers and Undo arrive. Returns a way to end that. */
async function failReads(page: Page): Promise<() => Promise<void>> {
  const fail = (route: Route) =>
    route.request().method() === "GET" ? route.fulfill({ status: 500 }) : route.fallback();
  await page.route(FUNCTIONS, fail);
  return () => page.unroute(FUNCTIONS, fail);
}

/** Lets answers and Undo reach the app, and drops its reply. Returns a way to end that. */
async function loseReplies(page: Page): Promise<() => Promise<void>> {
  const lose = async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  };
  await page.route(FUNCTIONS, lose);
  return () => page.unroute(FUNCTIONS, lose);
}

/**
 * Holds the next answer or Undo until `change` is made and the page shows the list from after it, so
 * that the page hears of the change before it hears that it was refused.
 */
async function overtake(page: Page, change: () => void | Promise<void>): Promise<void> {
  await page.route(FUNCTIONS, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const read = page.waitForResponse(
      (response) => response.url().includes("/_serverFn/") && response.request().method() === "GET",
    );
    await change();
    await (await read).finished();
    await expect(inNavigation(page)).toHaveText(/^Waiting\s*$/);
    await route.fallback();
  });
}

const failed = (page: Page) => main(page).getByText("This screen could not be loaded.");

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

test("an answer whose reply is lost is shown as saved, and leaves when it is sent", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  ask(db);
  await open(app, page);
  await own(page).click();
  await field(page).fill("Use two addresses.");
  await loseReplies(page);
  await button(page, "Send").click();
  await expect(undo(page)).toBeVisible();
  await expect(main(page)).not.toContainText("Already answered");
  expect(savedAnswer(db)).toBe("Use two addresses.");
  await sendWhenDue(db);
  await expect(nothing(page)).toBeVisible();
  await expect(main(page)).not.toContainText("not sent");
});

test("after a lost reply, Undo brings the answers back without a word of the loss", async ({
  app,
  db,
  page,
}) => {
  ask(db);
  await open(app, page);
  const restore = await loseReplies(page);
  await recommended(page).click();
  await expect(undo(page)).toBeVisible();
  await restore();
  await undo(page).click();
  await expect(recommended(page)).toBeFocused();
  expect(savedAnswer(db)).toBeNull();
  await expect(main(page)).not.toContainText("not saved");
  await expect(main(page)).not.toContainText("not sent");
});

test("a question that goes after a lost reply does not say that the answer was not sent", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  ask(db);
  await open(app, page);
  await loseReplies(page);
  const readsWork = await failReads(page);
  await recommended(page).click();
  await expect(main(page)).toContainText("No reply came");
  await expect.poll(() => savedAnswer(db)).toBe(RECOMMENDED);
  await sendWhenDue(db);
  await readsWork();
  await expect(main(page)).toContainText("no longer open", { timeout: 20_000 });
  await expect(main(page)).toContainText("may have been sent");
  await expect(main(page)).not.toContainText("was not sent");
  await button(page, "Close").click();
  await expect(nothing(page)).toBeVisible();
});

test("an answer and Undo show what became of them when the list cannot be read", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  ask(db);
  await open(app, page);
  await failReads(page);
  const unread = main(page).getByText("What waits for you could not be read.");
  await recommended(page).click();
  await expect(undo(page)).toBeVisible();
  await expect(own(page)).toHaveCount(0);
  await expect(unread).toBeVisible({ timeout: 20_000 });
  await expect(undo(page)).toBeVisible();
  await expect(main(page)).toContainText("Yes, edit the test");
  expect(savedAnswer(db)).toBe(RECOMMENDED);

  await undo(page).click();
  await expect(recommended(page)).toBeFocused();
  await expect(undo(page)).toHaveCount(0);
  expect(savedAnswer(db)).toBeNull();
  await expect(unread).toBeVisible({ timeout: 20_000 });
  await expect(main(page)).not.toContainText("too late");
  await expect(main(page)).not.toContainText("not sent");
  // The answers work again.
  await button(page, /^Drop the index/).click();
  await expect(undo(page)).toBeVisible();
  expect(savedAnswer(db)).toBe("Drop the index");
});

test("a refused answer shows the one that won when the list cannot be read", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  const id = ask(db);
  await deafen(page);
  await app.start();
  await page.goto(`${app.url}/waiting`);
  await failReads(page);
  answerQuestion(db, { id, option: "Drop the index" });
  await recommended(page).click();
  await expect(main(page)).toContainText("Already answered: Drop the index");
  await expect(main(page).getByText("What waits for you could not be read.")).toBeVisible({
    timeout: 20_000,
  });
  await expect(main(page)).toContainText("Already answered: Drop the index");
  await expect(main(page)).not.toContainText("took it back");
});

test("a refused Undo claims nothing of the run when the list cannot be read", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  const id = ask(db);
  await deafen(page);
  await app.start();
  await page.goto(`${app.url}/waiting`);
  await recommended(page).click();
  await expect(undo(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
  // Undone on another device, which this page has not heard.
  undoAnswer(db, id);
  await failReads(page);
  await undo(page).click();
  await expect(main(page)).toContainText("could not be undone", { timeout: 20_000 });
  await expect(main(page)).not.toContainText("The run continues");
});

test("a tap on an answer is told that the run was stopped, though the list says so first", async ({
  app,
  db,
  page,
}) => {
  ask(db);
  await open(app, page);
  await overtake(page, () => closeQuestion(db, RUN));
  await recommended(page).click();
  await expect(main(page)).toContainText("The run was stopped");
  await expect(main(page)).toContainText("Your answer was not sent.");
  await expect(focused(page)).toBeVisible();
  await button(page, "Close").click();
  await expect(nothing(page)).toBeVisible();
});

test("a tap on Undo is told that it is too late, though the list says so first", async ({
  app,
  db,
  page,
}) => {
  ask(db);
  await open(app, page);
  await recommended(page).click();
  await expect(undo(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
  await overtake(page, () => {
    write(db, () => db.prepare("UPDATE questions SET send_at = 1").run());
    return sendWhenDue(db);
  });
  await undo(page).click();
  await expect(main(page)).toContainText("too late to undo");
  await expect(main(page)).not.toContainText("Your answer was not sent.");
  await expect(focused(page)).toBeVisible();
  await button(page, "Close").click();
  await expect(nothing(page)).toBeVisible();
});

test("an Undo that did not get through keeps the card when the answer is sent", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  ask(db);
  await open(app, page);
  await recommended(page).click();
  await expect(undo(page)).toBeVisible();
  await page.route(FUNCTIONS, (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  await undo(page).click();
  await expect(main(page)).toContainText("may be that the answer was not taken back");
  await sendWhenDue(db);
  await expect(main(page)).toContainText("no longer open");
  await expect(main(page)).toContainText("the answer may have been sent");
  await expect(focused(page)).toBeVisible();
  await checkLayout(page, "waiting");
  await button(page, "Close").click();
  await expect(nothing(page)).toBeVisible();
});

test("an Undo pressed offline keeps the card when the answer was sent meanwhile", async ({
  app,
  context,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  ask(db);
  await open(app, page);
  await recommended(page).click();
  await expect(undo(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
  await context.setOffline(true);
  await undo(page).click();
  await expect(main(page)).toContainText("may be that the answer was not taken back");
  await sendWhenDue(db);
  await context.setOffline(false);
  await expect(inNavigation(page)).toHaveText(/^Waiting\s*$/, { timeout: 20_000 });
  await expect(main(page)).toContainText("the answer may have been sent");
  await button(page, "Close").click();
  await expect(nothing(page)).toBeVisible();
});

test("an Undo whose reply is lost is not said to be another device's", async ({
  app,
  db,
  page,
}) => {
  const id = ask(db);
  await deafen(page);
  await app.start();
  await page.goto(`${app.url}/waiting`);
  // Until the tap the page must not learn of the other answer.
  const readsWork = await failReads(page);
  answerQuestion(db, { id, option: "Drop the index" });
  await recommended(page).click();
  await expect(main(page)).toContainText("Already answered: Drop the index");
  await readsWork();
  await loseReplies(page);
  await undo(page).click();
  await expect(recommended(page)).toBeFocused();
  expect(savedAnswer(db)).toBeNull();
  await expect(main(page)).not.toContainText("Another device");
});

test("a tap on Waiting when reads fail keeps the screen and the text", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  ask(db);
  await open(app, page);
  await own(page).click();
  await field(page).fill("Use two addresses.");
  await failReads(page);
  await inNavigation(page).click();
  // Long enough for a read that fails to have replaced the screen.
  await page.waitForTimeout(1000);
  await expect(failed(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("Use two addresses.");
});

test("Waiting opened again waits for its list, and cannot fail once it is there", async ({
  app,
  db,
  page,
}) => {
  ask(db);
  await open(app, page);
  // It leads on to the run that asked.
  await page.getByRole("link", { name: "Runs" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Run");
  let fail = () => {};
  const held = new Promise<void>((resolve) => {
    fail = resolve;
  });
  await page.route(FUNCTIONS, async (route) => {
    await held;
    await route.fulfill({ status: 500 });
  });
  await inNavigation(page).click();
  await expect(main(page).locator("[data-state=loading]")).toBeVisible();
  await expect(own(page)).toBeHidden();
  fail();
  await expect(failed(page)).toBeVisible();
});

test("a screen reader is told of an answer and of the end from a place that stays", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  const id = ask(db);
  await open(app, page);
  await own(page).click();
  await field(page).fill("Use two addresses.");
  await field(page).blur();
  const region = await main(page)
    .getByRole("status")
    .filter({ hasText: "The run is paused" })
    .elementHandle();
  answerQuestion(db, { id, option: "Drop the index" });
  await expect(undo(page)).toBeVisible();
  expect(await region?.textContent()).toContain("Drop the index");
  await sendWhenDue(db);
  await expect(button(page, "Close")).toBeVisible();
  expect(await region?.textContent()).toContain("no longer open");
  expect(await region?.evaluate((element) => element.isConnected)).toBe(true);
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
