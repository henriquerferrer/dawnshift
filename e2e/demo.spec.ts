// The demo on a phone, as the owner opens it to look over the screens.
import { rmSync } from "node:fs";
import { test as base, expect, type Page } from "@playwright/test";
import { App, freePort } from "./app.ts";
import { Demo } from "./demo.ts";
import { pairedDevice } from "./seed.ts";
import { checkLayout } from "./surface-contract.ts";

const PHONE = { width: 390, height: 844 };

const test = base.extend<{ demo: Demo }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from this pattern
  demo: async ({}, use) => {
    // Without Tailscale, so it is at 127.0.0.1.
    const demo = new Demo();
    await use(demo);
    await demo.remove();
  },
});
test.use({ viewport: PHONE, hasTouch: true, isMobile: true });
test.describe.configure({ mode: "parallel" });

const main = (page: Page) => page.getByRole("main");
const go = (page: Page, name: RegExp) =>
  page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).tap();
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name });
/** Where a run says how it is doing. */
const tag = (page: Page) => page.getByRole("region", { name: /^F1\./ }).getByRole("status").first();
/** Enough for the stages of a whole run. */
const PATIENCE = { timeout: 90_000 };

/** Starts a feature from the Project screen, and lands on its run. */
async function start(page: Page, feature: RegExp): Promise<void> {
  await go(page, /^Project/);
  await button(page, feature).tap();
  await button(page, "Start").tap();
  await expect(page).toHaveURL(/\/runs\/\d+$/);
}

test("on a phone: Start, answer and watch it merge, Stop another, and Retry the stuck one", async ({
  demo,
  page,
}) => {
  test.setTimeout(240_000);
  const complaints: string[] = [];
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) complaints.push(message.text());
  });
  page.on("pageerror", (error) => complaints.push(String(error)));
  const url = await demo.start();
  await page.goto(url);
  await expect(page).toHaveURL(`${url}/waiting`);

  await start(page, /^F1\.1 /);
  await expect(tag(page)).toContainText("Waiting for you", PATIENCE);
  await main(page).getByRole("link", { name: "Answer the question" }).tap();
  await button(page, /Recommended/).tap();
  await expect(main(page)).toContainText("Nothing needs you right now.", PATIENCE);
  await go(page, /^Runs/);
  await expect(tag(page)).toContainText("Merged", PATIENCE);
  const events = page.getByRole("region", { name: "What happened" });
  for (const text of [
    /The review found \d problems/,
    "A check failed",
    "The failed check is run again",
  ]) {
    await expect(events).toContainText(text);
  }

  await start(page, /^F1\.2 /);
  await button(page, "Stop").tap();
  await button(page, "Stop the run").tap();
  await expect(tag(page)).toContainText("Stopped", PATIENCE);

  await start(page, /^F1\.3 /);
  await expect(tag(page)).toContainText("Stuck", PATIENCE);
  await button(page, "Retry").tap();
  await expect(tag(page)).toContainText("Merged", PATIENCE);
  expect(complaints).toEqual([]);
});

test("each screen of the demo keeps to the rules, with the longest question and with nothing", async ({
  demo,
  page,
}) => {
  test.setTimeout(120_000);
  const url = await demo.start();
  await page.goto(`${url}/pair`);
  await expect(page.locator("h1")).toHaveText("Pair this device");
  await checkLayout(page, "none");
  await page.goto(`${url}/runs`);
  await expect(main(page)).toContainText("No runs yet.");
  await checkLayout(page, "runs");
  await page.goto(`${url}/waiting`);
  await checkLayout(page, "waiting");
  await page.goto(`${url}/projects`);
  await expect(main(page)).toContainText("waits for F1.1");
  await checkLayout(page, "project");

  await page.setViewportSize(PHONE);
  await start(page, /^F1\.2 /);
  await expect(tag(page)).toContainText("Waiting for you", PATIENCE);
  await checkLayout(page, "runs");
  await page.goto(`${url}/waiting`);
  await expect(main(page).getByRole("button")).not.toHaveCount(0);
  await checkLayout(page, "waiting");
});

test("an ordinary start still refuses a device that is not paired, after a demo", async ({
  demo,
  page,
}) => {
  test.setTimeout(60_000);
  const url = await demo.start();
  await page.goto(`${url}/projects`);
  await expect(page.locator("h1")).toHaveText("Project");
  await demo.stop();

  const app = new App(await freePort());
  try {
    // The owner's own device, which must not stand for another one.
    pairedDevice(app.dataDir);
    await app.start();
    // The same browser, with whatever the demo left in it.
    await page.goto(`${app.url}/projects`);
    await expect(page).toHaveURL(`${app.url}/pair?to=%2Fprojects`);
    const refused = await page.request.get(`${app.url}/api/events`);
    expect(refused.status()).toBe(401);
  } finally {
    await app.kill();
    rmSync(app.dataDir, { recursive: true });
  }
});
