// The page stays open in these tests. What it shows changes because the app told it so.
import { once } from "node:events";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { sendCommand } from "../src/core/commands.ts";
import { type Db, openDb } from "../src/core/db/open.ts";
import { type App, test as base } from "./app.ts";

const test = base.extend<{ db: Db }>({
  /** The app's database, for sending commands. No screen sends one yet. */
  db: async ({ app }, use) => {
    const db = openDb(join(app.dataDir, "dawnshift.db"), "normal");
    await use(db);
    db.close();
  },
});

test.describe.configure({ mode: "parallel" });

const notice = (page: Page) => page.getByText("The runner is not answering.");
/** The runner knows no commands yet, so it refuses each one by name. */
const answer = (page: Page, kind: string) =>
  page.getByText(`refused: the runner does not know the command ${kind}`);

/** Opens the page and returns a check that it was not loaded again since. */
async function openPage(page: Page, url: string): Promise<() => Promise<void>> {
  const streaming = page.waitForResponse("**/api/events");
  await page.goto(url);
  expect((await streaming).status()).toBe(200);
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  return async () => {
    expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
  };
}

test("shows a command's answer, and a notice while the runner is dead", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(120_000);
  await app.startRunner();
  await app.start();
  const notReloaded = await openPage(page, app.url);
  await expect(notice(page)).toBeHidden();

  sendCommand(db, "dance");
  await expect(answer(page, "dance")).toBeVisible();

  await app.killRunner();
  await expect(notice(page)).toBeVisible({ timeout: 45_000 });
  await expect(answer(page, "dance")).toBeVisible();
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
  await app.startRunner();
  await app.start();
  const notReloaded = await openPage(page, app.url);
  await page.waitForTimeout(62_000);
  sendCommand(db, "dance");
  await expect(answer(page, "dance")).toBeVisible();
  expect(streams).toBe(1);
  await notReloaded();
});

test("shows a change made between rendering the page and opening the stream", async ({
  app,
  db,
  page,
}) => {
  await app.startRunner();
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
  const id = sendCommand(db, "dance");
  await expect
    .poll(() => db.prepare("SELECT answered_at FROM commands WHERE id = ?").pluck().get(id))
    .not.toBeNull();
  await page.waitForTimeout(1000);
  await expect(answer(page, "dance")).toBeHidden();
  expect(reads).toEqual([]);
  letStreamOpen();
  await expect(answer(page, "dance")).toBeVisible();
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
  await app.startRunner();
  await app.start();
  const proxy = await startProxy(app);
  try {
    const notReloaded = await openPage(page, proxy.url);
    await app.kill();
    await expect
      .poll(() => proxy.refused.filter((url) => url === "/api/events").length, { timeout: 20_000 })
      .toBeGreaterThan(1);
    sendCommand(db, "dance");
    await app.start();
    await expect(answer(page, "dance")).toBeVisible({ timeout: 15_000 });

    // The stream works again too.
    sendCommand(db, "sing");
    await expect(answer(page, "sing")).toBeVisible();
    await notReloaded();
  } finally {
    proxy.server.closeAllConnections();
    proxy.server.close();
  }
});
