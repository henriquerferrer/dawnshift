// The page stays open in these tests. What it shows changes because the app told it so. They
// watch whether the runner answers; e2e/waiting.spec.ts does it with questions.
import { once } from "node:events";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { signal } from "../src/core/changes.ts";
import { readAnswer, sendCommand } from "../src/core/commands.ts";
import type { Signal } from "../src/core/contract.ts";
import { type Db, openDb, write } from "../src/core/db/open.ts";
import { type App, test as base } from "./app.ts";
import { runnerAnswers, runnerIsSilent } from "./seed.ts";

const test = base.extend<{ db: Db }>({
  /** The app's database, for doing what the runner does, and for sending a command that it refuses. */
  db: async ({ app }, use) => {
    const db = openDb(join(app.dataDir, "dawnshift.db"), "normal");
    await use(db);
    db.close();
  },
});

test.describe.configure({ mode: "parallel" });

const notice = (page: Page) => page.getByText("The runner is not answering.");

/**
 * Opens the page and returns a check that it was not loaded again since. The page keeps what its
 * stream brings, for `hears`.
 */
async function openPage(page: Page, url: string): Promise<() => Promise<void>> {
  await page.addInitScript(() => {
    const signals: unknown[] = [];
    Object.assign(window, { signals });
    window.EventSource = class extends EventSource {
      constructor(address: string | URL) {
        super(address);
        this.addEventListener("message", ({ data }) => signals.push(JSON.parse(data)));
      }
    };
  });
  const streaming = page.waitForResponse("**/api/events");
  await page.goto(url);
  expect((await streaming).status()).toBe(200);
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  return async () => {
    expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
  };
}

/** Waits for a signal to arrive on the page's own stream. */
const hears = (page: Page, signal: Signal) =>
  expect
    .poll(() => page.evaluate(() => (window as unknown as { signals: unknown[] }).signals))
    .toContainEqual(signal);

/** Saves a change that only the signal itself tells of, unlike the runner's silence. */
function change(db: Db, id: string): Signal {
  write(db, () => signal(db, "question", id));
  return { topic: "question", id };
}

test("hears that a command was answered, and shows a notice while the runner is dead", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(120_000);
  await app.startRunner();
  await app.start();
  const notReloaded = await openPage(page, app.url);
  await expect(notice(page)).toBeHidden();

  const id = sendCommand(db, "dance");
  await hears(page, { topic: "command", id: String(id) });
  expect(readAnswer(db, id)).toMatchObject({ ok: false });

  await app.killRunner();
  await expect(notice(page)).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("Nothing needs you right now.")).toBeVisible();
  await app.startRunner();
  await expect(notice(page)).toBeHidden();
  await notReloaded();
});

test("shows a change made after the stream was idle for a minute", async ({ app, db, page }) => {
  test.setTimeout(120_000);
  let streams = 0;
  page.on("request", (sent) => {
    if (sent.url().endsWith("/api/events")) streams++;
  });
  await app.start();
  const notReloaded = await openPage(page, app.url);
  await expect(notice(page)).toBeVisible();
  await page.waitForTimeout(62_000);
  await hears(page, change(db, "after the minute"));
  runnerAnswers(db);
  await expect(notice(page)).toBeHidden();
  expect(streams).toBe(1);
  await notReloaded();
});

test("shows a change made between rendering the page and opening the stream", async ({
  app,
  db,
  page,
}) => {
  runnerAnswers(db);
  await app.start();
  let letStreamOpen = () => {};
  const held = new Promise<void>((resolve) => {
    letStreamOpen = resolve;
  });
  let asked = () => {};
  const streamAsked = new Promise<void>((resolve) => {
    asked = resolve;
  });
  await page.route("**/api/events", async (route) => {
    asked();
    await held;
    await route.continue();
  });
  // A page that starts more than a second after it was rendered reads by itself, and a slow read
  // could find the answer. By this clock what was rendered is never old.
  await page.clock.setFixedTime(new Date());
  const reads: string[] = [];
  page.on("request", (sent) => {
    if (sent.url().includes("/_serverFn/")) reads.push(sent.url());
  });
  await page.goto(app.url);
  await streamAsked;
  runnerIsSilent(db);
  await page.waitForTimeout(1000);
  await expect(notice(page)).toBeHidden();
  expect(reads).toEqual([]);
  letStreamOpen();
  await expect(notice(page)).toBeVisible();
});

/** Passes requests on to the app, and answers 502 while it is down, as `tailscale serve` does. */
async function startProxy(app: App): Promise<{ server: Server; url: string; refused: string[] }> {
  const refused: string[] = [];
  const server = createServer((incoming, outgoing) => {
    const { method, url, headers } = incoming;
    const onward = request({ host: "127.0.0.1", port: app.port, method, path: url, headers });
    onward.on("response", (reply) => {
      outgoing.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(outgoing);
      reply.on("error", () => outgoing.destroy());
    });
    onward.on("error", () => {
      if (outgoing.headersSent) return outgoing.destroy();
      refused.push(url ?? "");
      outgoing.writeHead(502).end();
    });
    outgoing.on("close", () => onward.destroy());
    incoming.pipe(onward);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}`, refused };
}

test("reconnects by itself when the app is back, and shows what changed meanwhile", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  runnerAnswers(db);
  const proxy = await startProxy(app);
  // As with `tailscale serve`, the browser knows the app by the proxy's address.
  app.setOrigin(proxy.url);
  await app.start();
  try {
    const notReloaded = await openPage(page, proxy.url);
    await app.kill();
    await expect
      .poll(() => proxy.refused.filter((url) => url === "/api/events").length, { timeout: 20_000 })
      .toBeGreaterThan(1);
    await expect(page.getByText("Reconnecting.")).toBeVisible();
    runnerIsSilent(db);
    await app.start();
    await expect(notice(page)).toBeVisible({ timeout: 15_000 });

    // The stream works again too.
    await hears(page, change(db, "after the break"));
    runnerAnswers(db);
    await expect(notice(page)).toBeHidden();
    await notReloaded();
  } finally {
    proxy.server.closeAllConnections();
    proxy.server.close();
  }
});
