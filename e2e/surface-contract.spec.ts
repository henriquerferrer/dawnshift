// Opens every page there is, by the route tree that Start generates, and checks it against
// docs/ui/surface-contract.md. A new page is covered without a change here.
import { resolve } from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import tailwindcss from "@tailwindcss/vite";
import type { AnyRoute } from "@tanstack/react-router";
import viteReact from "@vitejs/plugin-react";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createServer, type Plugin, runnerImport, type ViteDevServer } from "vite";
import { pagesOf } from "../src/app/route-data.ts";
import { openDb } from "../src/core/db/open.ts";
import { databasePath } from "../src/core/settings.ts";
import { freePort, test } from "./app.ts";
import { runnerAnswers, runnerIsSilent, seed } from "./seed.ts";
import { checkLayout, checkState, checkUnfinished, emptyWords } from "./surface-contract.ts";

// Vite reads the tree because Node cannot: the routes import a style sheet.
const { module } = await runnerImport<{ routeTree: AnyRoute }>(resolve("src/routeTree.gen.ts"), {
  configFile: false,
  logLevel: "error",
  define: { __APP_VERSION__: '"test"' },
});
const PAGES = pagesOf(module.routeTree);

test.describe.configure({ mode: "parallel" });

for (const { route, address, nav, states } of PAGES) {
  for (const state of states) {
    test(`${route}, ${state}`, async ({ app, page }) => {
      test.setTimeout(60_000);
      const url = app.url + address;
      if (state === "ready" || state === "empty") {
        seed(app.dataDir, state);
        await app.start();
        await page.goto(url);
        await checkState(page, state);
        return checkLayout(page, nav);
      }
      seed(app.dataDir, states.includes("empty") ? "empty" : "ready");
      await app.start();
      let empty: string | undefined;
      if (states.includes("empty")) {
        await page.goto(url);
        empty = await emptyWords(page);
      }
      const from = PAGES.find((other) => other.nav !== nav && other.nav !== "none");
      if (!from) throw new Error("there is no other page to come from");
      await checkUnfinished(
        page,
        { from: app.url + from.address, address: url, nav, state },
        empty,
      );
    });
  }
}

const mainNavigation = (page: Page) => page.getByRole("navigation", { name: "Main" });
const heading = (page: Page) => page.getByRole("heading", { level: 1 });

test("/ goes to Waiting, and Back from Project returns there", async ({ app, page }) => {
  seed(app.dataDir, "empty");
  await app.start();
  await page.goto(app.url);
  await expect(page).toHaveURL(`${app.url}/waiting`);
  await expect(page).toHaveTitle("Waiting · Dawnshift");

  await mainNavigation(page).getByRole("link", { name: "Project" }).click();
  await expect(heading(page)).toHaveText("Project");
  await expect(page).toHaveTitle("Project · Dawnshift");
  await page.goBack();
  await expect(page).toHaveURL(`${app.url}/waiting`);
  await expect(heading(page)).toHaveText("Waiting");
});

for (const address of ["/nowhere", "/waiting/nowhere", "/runs/1/nowhere"]) {
  test(`${address} leads nowhere and says so, inside the shell`, async ({ app, page }) => {
    seed(app.dataDir, "empty");
    await app.start();
    const response = await page.goto(app.url + address);
    expect(response?.status()).toBe(404);
    await expect(heading(page)).toHaveText("Page not found");
    await expect(page).toHaveTitle("Page not found · Dawnshift");
    await expect(page.getByRole("main")).toContainText("Nothing is at this address.");
    await expect(mainNavigation(page).locator("[aria-current]")).toHaveCount(0);
    await mainNavigation(page).getByRole("link", { name: "Waiting" }).click();
    await expect(heading(page)).toHaveText("Waiting");
    await expect(page).toHaveTitle("Waiting · Dawnshift");
  });
}

const reconnecting = (page: Page) => page.getByText("Reconnecting.");
const runnerSilent = (page: Page) => page.getByText("The runner is not answering.");

test("says that it is reconnecting, keeps the content, and reads again once it is back", async ({
  app,
  page,
}) => {
  test.setTimeout(60_000);
  seed(app.dataDir, "empty");
  await app.start();
  await page.goto(`${app.url}/waiting`);
  await page.waitForLoadState("networkidle");
  await expect(reconnecting(page)).toBeHidden();
  // A screen reader hears a change of words in a region that was there before.
  const region = await page.getByRole("main").getByRole("status").first().elementHandle();

  await app.kill();
  await expect(reconnecting(page)).toBeVisible();
  expect(await region?.textContent()).toMatch(/^Reconnecting\./);
  await expect(page.getByText("Nothing needs you right now.")).toBeVisible();
  await expect(runnerSilent(page)).toBeHidden();
  await checkLayout(page, "waiting");

  const db = openDb(databasePath(app.dataDir), "normal");
  runnerIsSilent(db);
  db.close();
  await app.start();
  await expect(reconnecting(page)).toBeHidden({ timeout: 20_000 });
  // That it was silent was signalled to nobody, so the page has read it again.
  await expect(runnerSilent(page)).toBeVisible();
});

test("another screen still opens while the connection is lost", async ({ app, page }) => {
  seed(app.dataDir, "empty");
  await app.start();
  await page.goto(`${app.url}/waiting`);
  await page.waitForLoadState("networkidle");
  await app.kill();
  await expect(reconnecting(page)).toBeVisible();
  await mainNavigation(page).getByRole("link", { name: "Runs" }).click();
  await expect(heading(page)).toHaveText("Runs");
  await expect(page.getByText("No runs yet.")).toBeVisible();
  await expect(reconnecting(page)).toBeVisible();
});

test("says that the runner is not answering, for as long as it does not", async ({ app, page }) => {
  await app.start();
  await page.goto(`${app.url}/waiting`);
  await expect(runnerSilent(page)).toBeVisible();
  await expect(page.getByText("Nothing needs you right now.")).toBeVisible();
  await checkLayout(page, "waiting");

  const db = openDb(databasePath(app.dataDir), "normal");
  runnerAnswers(db);
  db.close();
  await expect(runnerSilent(page)).toBeHidden();
});

test("a screen that failed while the connection was lost opens once it is back", async ({
  app,
  page,
}) => {
  test.setTimeout(60_000);
  seed(app.dataDir, "empty");
  await app.start();
  await page.goto(`${app.url}/waiting`);
  await page.waitForLoadState("networkidle");
  // No screen reads anything yet, so this one is made to.
  await page.evaluate(() => {
    const runs = window.__TSR_ROUTER__?.routesById["/runs/"];
    if (!runs) throw new Error("there is no such route");
    runs.options.loader = async () => void (await fetch("/api/health"));
  });
  await app.kill();
  await expect(reconnecting(page)).toBeVisible();
  await mainNavigation(page).getByRole("link", { name: "Runs" }).click();
  const failed = page.getByRole("main").locator("[data-state=failed]");
  await expect(failed).toBeVisible();

  await app.start();
  await expect(reconnecting(page)).toBeHidden({ timeout: 20_000 });
  await expect(failed).toBeHidden();
  await expect(page.getByText("No runs yet.")).toBeVisible();
});

test("says that it could not read whether the runner answers, and reads it on Retry", async ({
  app,
  page,
}) => {
  test.setTimeout(60_000);
  seed(app.dataDir, "empty");
  await app.start();
  await page.goto(`${app.url}/waiting`);
  await page.waitForLoadState("networkidle");
  let fails = true;
  await page.route("**/_serverFn/**", (route) =>
    fails ? route.fulfill({ status: 500 }) : route.fallback(),
  );
  const db = openDb(databasePath(app.dataDir), "normal");
  runnerIsSilent(db);
  db.close();
  // The page tries a few times before it gives up.
  const unread = page.getByText("Whether the runner is answering could not be read.");
  await expect(unread).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Nothing needs you right now.")).toBeVisible();
  await checkLayout(page, "waiting");

  fails = false;
  await page.getByRole("main").getByRole("button", { name: "Retry" }).press("Enter");
  await expect(unread).toBeHidden();
  await expect(runnerSilent(page)).toBeVisible();
  await expect(page.locator(":focus")).toBeVisible();
});

// The rest is about the checks above, and about parts that no screen uses yet.

/** Renders the Time of /time.html on the server, as the app does with its pages. */
const renderTime: Plugin = {
  name: "render-time",
  async transformIndexHtml(html, { server, originalUrl = "" }) {
    const at = new URL(originalUrl, "http://localhost").searchParams.get("at");
    if (!server || at === null) return html;
    const { Time } = await server.ssrLoadModule(resolve("src/app/components/Time.tsx"));
    return html.replace("<!--rendered-->", renderToString(createElement(Time, { at: Number(at) })));
  },
};

const harnessTest = base.extend<object, { harness: ViteDevServer }>({
  harness: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures from this pattern
    async ({}, use) => {
      const server = await createServer({
        configFile: false,
        root: "e2e/harness",
        cacheDir: resolve("node_modules/.vite-harness"),
        logLevel: "error",
        server: {
          host: "127.0.0.1",
          port: await freePort(),
          strictPort: true,
          // Some of these pages fail on purpose.
          forwardConsole: false,
          fs: { allow: [resolve(".")] },
        },
        plugins: [viteReact(), tailwindcss(), renderTime],
      });
      await server.listen();
      await use(server);
      await server.close();
    },
    { scope: "worker" },
  ],
});

const urlOf = (server: ViteDevServer) => `http://127.0.0.1:${server.config.server.port}`;

/** Answers the harness's requests for data. */
async function answer(page: Page, rows: string[]) {
  await page.route("**/_serverFn/**", (route) => route.fulfill({ json: rows }));
}

for (const state of ["ready", "loading", "empty", "failed"] as const) {
  harnessTest(`a page that keeps the rules passes, ${state}`, async ({ harness, page }) => {
    await answer(page, state === "empty" ? [] : ["Run 12"]);
    const address = `${urlOf(harness)}/good`;
    if (state === "ready" || state === "empty") {
      await page.goto(address);
      await checkState(page, state);
      return checkLayout(page, "waiting");
    }
    const from = `${urlOf(harness)}/start`;
    await checkUnfinished(page, { from, address, nav: "waiting", state }, "No runs yet.");
    await expect(page.getByText("Run 12")).toBeVisible();
  });
}

// React keeps the screen that was there in the page, hidden, while the next one loads.
for (const state of ["loading", "failed"] as const) {
  harnessTest(`it also passes after a page that was empty, ${state}`, async ({ harness, page }) => {
    await answer(page, ["Run 12"]);
    const [from, address] = [`${urlOf(harness)}/empty-start`, `${urlOf(harness)}/good`];
    await checkUnfinished(page, { from, address, nav: "waiting", state }, "Nothing here yet.");
    await expect(page.getByText("Run 12")).toBeVisible();
  });
}

harnessTest(
  "a screen reader is told of loading and failure from a place that stays",
  async ({ harness, page }) => {
    await answer(page, ["Run 12"]);
    await page.goto(`${urlOf(harness)}/start`);
    await expect(page.getByText("Run 12")).toBeVisible();
    const region = page.locator("main > [role=status]");
    await expect(region).toHaveText("");
    const same = await region.elementHandle();

    let fail = () => {};
    const held = new Promise<void>((resolve) => {
      fail = resolve;
    });
    await page.route("**/_serverFn/**", async (route) => {
      await held;
      await route.fulfill({ status: 500 });
    });
    await page.evaluate(() => history.pushState(null, "", "/good"));
    await expect(region).toHaveText("Loading");
    fail();
    await expect(region).toHaveText("This screen could not be loaded");
    expect(await same?.textContent()).toBe("This screen could not be loaded");
  },
);

harnessTest("a page without navigation passes when it says so", async ({ harness, page }) => {
  await answer(page, ["Run 12"]);
  await page.goto(`${urlOf(harness)}/no-navigation`);
  await expect(page.getByText("Run 12")).toBeVisible();
  await checkLayout(page, "none");
  await expect(checkLayout(page, "waiting")).rejects.toThrow("navigation");
});

/** The outline of a focused control, and its distance from it. */
const OUTLINE = 4;

/** How much of the focused control, with its outline, lies under the navigation or the shell's notice, in px. */
const coveredFocus = (page: Page) =>
  page.evaluate((outline) => {
    const box = document.activeElement?.getBoundingClientRect();
    if (!box) throw new Error("nothing has the focus");
    const [top, bottom] = [box.top - outline, box.bottom + outline];
    const covers = document.querySelectorAll("nav, main > .sticky");
    return Math.max(
      ...[...covers].map((element) => {
        const cover = element.getBoundingClientRect();
        const beside = Math.min(box.right, cover.right) <= Math.max(box.left, cover.left);
        if (beside) return 0;
        return Math.min(bottom, cover.bottom) - Math.max(top, cover.top);
      }),
      0,
    );
  }, OUTLINE);

for (const width of [360, 1280]) {
  for (const trouble of ["none", "reconnecting", "silent", "unread"]) {
    harnessTest(
      `Tab never leaves a control under the bar or the notice, ${width}px, ${trouble}`,
      async ({ harness, page }) => {
        await answer(page, ["Run 12"]);
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${urlOf(harness)}/long?trouble=${trouble}`);
        const rows = page.getByRole("button", { name: /^Row/ });
        await expect(rows).toHaveCount(40);
        const covered: string[] = [];
        for (const key of ["Tab", "Shift+Tab"]) {
          const names = await rows.allInnerTexts();
          if (key === "Shift+Tab") names.reverse();
          await rows
            .filter({ hasText: names[0] as string })
            .first()
            .focus();
          for (const name of names.slice(1)) {
            await page.keyboard.press(key);
            await expect(page.locator(":focus")).toHaveText(name);
            const by = await coveredFocus(page);
            if (by > 0) covered.push(`${key} to ${name}: ${by}px`);
          }
        }
        expect(covered).toEqual([]);
      },
    );
  }
}

for (const [path, problem] of [
  ["two-headings", "h1"],
  ["two-mains", "main"],
  ["wrong-entry", "Waiting"],
  ["wide", "scrolls sideways"],
  ["small-button", "under 44px"],
  ["cut-off-button", "cut off"],
  ["unnamed-field", "label"],
] as const) {
  harnessTest(`the check refuses a page with ${path}`, async ({ harness, page }) => {
    await answer(page, ["Run 12"]);
    await page.goto(`${urlOf(harness)}/${path}`);
    await expect(page.getByText("Run 12").first()).toBeVisible();
    await expect(checkLayout(page, "waiting")).rejects.toThrow(problem);
  });
}

for (const [path, state, problem] of [
  ["only-a-heading", "ready", "nothing but a heading"],
  ["empty-without-words", "empty", "toHaveText"],
  ["empty-with-only-a-button", "empty", "no words"],
  ["loading-without-words", "loading", "data-state=loading"],
  ["failed-as-empty", "failed", "data-state=empty"],
  ["failed-as-empty-in-its-own-words", "failed", "No runs yet."],
  ["failed-with-only-retry", "failed", "no words"],
  ["failed-without-retry", "failed", "Retry"],
  ["retry-does-nothing", "failed", "stays after the data came"],
] as const) {
  harnessTest(`the check refuses a page with ${path}`, async ({ harness, page }) => {
    await answer(page, state === "empty" ? [] : ["Run 12"]);
    const address = `${urlOf(harness)}/${path}`;
    const check = async () => {
      if (state === "loading" || state === "failed") {
        const from = `${urlOf(harness)}/start`;
        return checkUnfinished(page, { from, address, nav: "waiting", state }, "No runs yet.");
      }
      await page.goto(address);
      await expect(heading(page)).toBeVisible();
      await page.waitForLoadState("networkidle");
      await checkState(page, state);
    };
    await expect(check()).rejects.toThrow(problem);
  });
}

/** Reads the empty text from the page, as the check of the app's own pages does. */
async function checkFailedAfterEmpty(page: Page, harness: ViteDevServer, path: string) {
  await answer(page, []);
  const address = `${urlOf(harness)}/${path}`;
  await page.goto(address);
  const empty = await emptyWords(page);
  const from = `${urlOf(harness)}/start`;
  await checkUnfinished(page, { from, address, nav: "waiting", state: "failed" }, empty);
}

for (const path of [
  "failed-as-empty-in-its-own-words",
  "failed-as-empty-without-its-button",
  "failed-as-empty-around-a-button",
]) {
  harnessTest(`the check reads the empty text and refuses ${path}`, async ({ harness, page }) => {
    await expect(checkFailedAfterEmpty(page, harness, path)).rejects.toThrow("No runs yet.");
  });
}

harnessTest("a page whose empty state has a button passes, failed", async ({ harness, page }) => {
  await checkFailedAfterEmpty(page, harness, "good-with-a-button");
  await expect(page.getByText("No runs yet.")).toBeVisible();
});

// Neither the time on the server nor the one in most places on earth.
harnessTest.describe("in Kathmandu", () => {
  harnessTest.use({ timezoneId: "Asia/Kathmandu", locale: "en-US" });

  harnessTest("Time is in the device's zone, and hydrates cleanly", async ({ harness, page }) => {
    const complaints: string[] = [];
    page.on("console", (message) => {
      if (["error", "warning"].includes(message.type())) complaints.push(message.text());
    });
    page.on("pageerror", (error) => complaints.push(String(error)));
    const at = Date.UTC(2026, 11, 27, 8, 5);
    const response = await page.goto(`${urlOf(harness)}/time.html?at=${at}`);
    // The server's guess is there, and not to be seen.
    expect(await response?.text()).toMatch(/<time[^>]* class="invisible[^>]*>08:05</);
    const time = page.locator("time");
    await expect(time).toHaveText("13:50");
    await expect(time).toBeVisible();
    await expect(time).toHaveAttribute("datetime", "2026-12-27T08:05:00.000Z");
    expect(complaints).toEqual([]);
  });
});
