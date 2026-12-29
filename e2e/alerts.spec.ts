// Alerts, from the service worker to the panel on the Project screen. A test's browser is not
// allowed to subscribe at a real push service, so a stand-in takes that part. The runner's part is
// tested in src/runner/push.
import { createECDH } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { pagesOf } from "../src/app/route-data.ts";
import { savePublicKey, saveSubscription, subscriptions } from "../src/core/alerts.ts";
import { answerCommand, claimCommand } from "../src/core/commands.ts";
import type { Alert, CommandAnswer } from "../src/core/contract.ts";
import { type Db, openDb, write } from "../src/core/db/open.ts";
import { createPairingCode, listDevices } from "../src/core/devices.ts";
import { readRun } from "../src/core/runs.ts";
import { databasePath } from "../src/core/settings.ts";
import { Alerts, saveAlerts } from "../src/runner/push/alerts.ts";
import { type App, test as base } from "./app.ts";
import { readRouteTree } from "./route-tree.ts";
import { addRun, ask, getStuck, pairedDevice, seed } from "./seed.ts";
import { checkLayout } from "./surface-contract.ts";

const test = base.extend<{ db: Db }>({
  db: async ({ app }, use) => {
    seed(app.dataDir, "empty");
    const db = openDb(databasePath(app.dataDir), "normal");
    await use(db);
    db.close();
  },
});

test.describe.configure({ mode: "parallel" });

const KEY = createECDH("prime256v1").generateKeys("base64url");
const ENDPOINT = "https://web.push.apple.com/";

const panel = (page: Page) => page.getByRole("region", { name: "Alerts", exact: true });
const button = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true });
const turnOn = (page: Page) => button(page, "Turn on alerts");
const sendTest = (page: Page) => button(page, "Send a test alert");
const turnOff = (page: Page) => button(page, "Turn off");
const focused = (page: Page) => page.locator(":focus");

type StandIn = { permission: string; answer: NotificationPermission };

/**
 * Stands in for the browser's part. `answer` is what the owner says when they are asked. The
 * permission and the subscription stay when the page is loaded again, as real ones do.
 */
async function standIn(page: Page, answer: StandIn["answer"] = "granted"): Promise<void> {
  await page.addInitScript(
    ({ answer, endpoint }) => {
      const state = {
        get permission() {
          return localStorage.getItem("permission") ?? "default";
        },
        set permission(permission) {
          localStorage.setItem("permission", permission);
        },
        answer,
      };
      Object.assign(window, { standIn: state });
      Object.defineProperty(Notification, "permission", { get: () => state.permission });
      Notification.requestPermission = async () => {
        state.permission = state.answer;
        return state.answer;
      };
      const read = () => {
        const name = localStorage.getItem("subscription");
        if (name === null) return null;
        const json = {
          endpoint: endpoint + name,
          expirationTime: null,
          keys: { p256dh: `B${"a".repeat(86)}`, auth: "b".repeat(22) },
        };
        const unsubscribe = async () => {
          localStorage.removeItem("subscription");
          return true;
        };
        return { ...json, toJSON: () => json, unsubscribe } as unknown as PushSubscription;
      };
      PushManager.prototype.getSubscription = async () => read();
      PushManager.prototype.subscribe = async (options) => {
        if (state.permission !== "granted") throw new Error("not allowed");
        if (!options?.userVisibleOnly) throw new Error("a silent push is not allowed");
        if (read()) throw new Error("there is one already");
        localStorage.setItem("key", String(options.applicationServerKey));
        const count = Number(localStorage.getItem("count") ?? 0) + 1;
        localStorage.setItem("count", String(count));
        localStorage.setItem("subscription", `browser-${count}`);
        return read() as PushSubscription;
      };
    },
    { answer, endpoint: ENDPOINT },
  );
}

async function open(app: App, page: Page, address = "/projects/caduceus"): Promise<void> {
  await app.start();
  await page.goto(app.url + address);
  await page.waitForLoadState("networkidle");
}

/** Answers the next command as the runner would. */
async function answerNext(db: Db, answer: CommandAnswer): Promise<void> {
  await expect
    .poll(() => {
      const command = claimCommand(db);
      if (command) answerCommand(db, command.id, answer);
      return command;
    })
    .toMatchObject({ kind: "test_alert" });
}

const PAGES = pagesOf(await readRouteTree());

test("/sw.js is served as a script and takes control of every screen", async ({
  app,
  db: _,
  browser,
}) => {
  test.setTimeout(60_000);
  await app.start();
  const answer = await fetch(`${app.url}/sw.js`);
  expect(answer.status).toBe(200);
  expect(answer.headers.get("Content-Type")).toMatch(/^(text|application)\/javascript/);
  const token = pairedDevice(app.dataDir);
  expect(PAGES.length).toBeGreaterThan(5);
  for (const { address, nav } of PAGES) {
    // A new browser each time: one that has the worker already would not show who brought it.
    const context = await browser.newContext();
    if (nav !== "none") {
      await context.addCookies([
        { name: "dawnshift_device", value: token, url: app.url, httpOnly: true },
      ]);
    }
    const page = await context.newPage();
    await page.goto(app.url + address);
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL), address)
      .toBe(`${app.url}/sw.js`);
    const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    expect(scope).toBe(`${app.url}/`);
    await context.close();
  }
});

test("the app can be put on a home screen", async ({ app, db: _, page, request }) => {
  await open(app, page, "/waiting");
  const link = (rel: string) => page.locator(`link[rel="${rel}"]`).getAttribute("href");
  const address = await link("manifest");
  const answer = await request.get(`${app.url}${address}`);
  expect(answer.headers()["content-type"]).toContain("application/manifest+json");
  const manifest = await answer.json();
  // On an iPhone, only a page with this gets alerts.
  expect(manifest).toMatchObject({ name: "Dawnshift", display: "standalone", start_url: "/" });
  const icons = [
    ...manifest.icons.map(({ src }: { src: string }) => src),
    await link("apple-touch-icon"),
    await link("icon"),
  ];
  for (const icon of icons) {
    const found = await request.get(app.url + icon);
    expect([found.status(), found.headers()["content-type"]], icon).toEqual([200, "image/png"]);
  }
  // Chrome lists what keeps it from offering to install the page.
  const session = await page.context().newCDPSession(page);
  const { errors } = await session.send("Page.getAppManifest");
  expect(errors).toEqual([]);
});

test("the service worker shows an alert, and a tap opens its address", async ({
  app,
  db: _,
  context,
  page,
}) => {
  await context.grantPermissions(["notifications"]);
  await open(app, page, "/waiting");
  await page.evaluate(() => navigator.serviceWorker.ready);
  const worker = context.serviceWorkers()[0];
  if (!worker) throw new Error("there is no service worker");
  const session = await context.newCDPSession(page);
  const registered = new Promise<string>((resolve) => {
    session.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const [first] = registrations;
      if (first) resolve(first.registrationId);
    });
  });
  await session.send("ServiceWorker.enable");
  const alert: Alert = {
    title: "F2.4 is stuck",
    body: "Invitations can be sent again",
    url: "/runs/1",
    tag: "alert-7",
  };
  const deliver = async () =>
    session.send("ServiceWorker.deliverPushMessage", {
      origin: app.url,
      registrationId: await registered,
      data: JSON.stringify(alert),
    });
  const shown = () =>
    page.evaluate(async () => {
      const { getNotifications } = ServiceWorkerRegistration.prototype;
      const found = await getNotifications.call(await navigator.serviceWorker.ready);
      return found.map(({ title, body, tag }) => ({ title, body, tag }));
    });
  await deliver();
  const { url: _url, ...words } = alert;
  await expect.poll(shown).toEqual([words]);
  // One that was sent twice is there once.
  await deliver();
  await page.waitForTimeout(500);
  expect(await shown()).toEqual([words]);

  const opened = await worker.evaluate(async () => {
    const scope = globalThis as unknown as {
      registration: ServiceWorkerRegistration;
      clients: { openWindow: (url: string) => Promise<null> };
      dispatchEvent: (event: Event) => void;
      NotificationEvent: new (type: string, init: object) => Event;
    };
    const [notification] = await scope.registration.getNotifications();
    const addresses: string[] = [];
    // A browser lets a worker open a window only after a real tap.
    scope.clients.openWindow = async (url) => {
      addresses.push(url);
      return null;
    };
    scope.dispatchEvent(new scope.NotificationEvent("notificationclick", { notification }));
    return addresses;
  });
  expect(opened).toEqual(["/runs/1"]);
  await expect.poll(shown).toEqual([]);
});

test("alerts are turned on from a tap, tested, and turned off", async ({ app, db, page }) => {
  savePublicKey(db, KEY);
  await standIn(page);
  await open(app, page);
  await expect(panel(page)).toContainText("This device gets no alerts.");
  await checkLayout(page, "project");

  await turnOn(page).press("Enter");
  await expect(sendTest(page)).toBeVisible();
  await expect(panel(page)).toContainText("This device gets an alert when");
  await expect(panel(page).getByRole("status")).toHaveText("Alerts are on.");
  await expect(focused(page)).toHaveText("Send a test alert");
  expect(await page.evaluate(() => localStorage.getItem("key"))).toBe(KEY);
  const [device] = listDevices(db);
  expect(subscriptions(db)).toMatchObject([
    { name: device?.name, endpoint: `${ENDPOINT}browser-1` },
  ]);
  await checkLayout(page, "project");

  await sendTest(page).press("Enter");
  await expect(button(page, "Sending")).toBeVisible();
  await answerNext(db, { ok: true, result: { sent: 1 } });
  await expect(panel(page).getByRole("status")).toContainText("Sent to each device");
  await expect(sendTest(page)).toBeFocused();
  await checkLayout(page, "project");

  await page.reload();
  await expect(sendTest(page)).toBeVisible();
  await turnOff(page).press("Enter");
  await expect(turnOn(page)).toBeFocused();
  await expect(panel(page).getByRole("status")).toHaveText("Alerts are off.");
  expect(subscriptions(db)).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("subscription"))).toBeNull();
});

test("the test button says in words what went wrong", async ({ app, db, page }) => {
  test.setTimeout(60_000);
  savePublicKey(db, KEY);
  await standIn(page);
  await open(app, page);
  await turnOn(page).click();
  const status = panel(page).getByRole("status");

  await sendTest(page).press("Enter");
  await answerNext(db, {
    ok: false,
    reason:
      "iPhone did not get it: the push service answered 503\niPad does not get alerts any more, so turn them on there again",
  });
  await expect(status).toContainText(
    "The test did not work: iPhone did not get it: the push service answered 503",
  );
  await expect(status).toHaveCSS("white-space-collapse", "preserve-breaks");
  await expect(sendTest(page)).toBeFocused();
  await checkLayout(page, "project");

  // Nobody takes the next one.
  await sendTest(page).press("Enter");
  await expect(status).toHaveText("The runner is not answering, so nothing was sent.", {
    timeout: 20_000,
  });
  expect(claimCommand(db)).toBeUndefined();

  await page.route("**/_serverFn/**", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  await sendTest(page).press("Enter");
  await expect(status).toContainText("No reply came");
});

test("a subscription that the runner removed shows as off, without a reload", async ({
  app,
  db,
  page,
}) => {
  savePublicKey(db, KEY);
  await standIn(page);
  await open(app, page);
  await turnOn(page).click();
  await sendTest(page).focus();
  // New keys, as with a new data folder, do away with the old subscriptions.
  const other = createECDH("prime256v1").generateKeys("base64url");
  savePublicKey(db, other);
  await expect(turnOn(page)).toBeFocused();
  // The browser still has the one from before, which would be in the way.
  await turnOn(page).press("Enter");
  await expect(sendTest(page)).toBeVisible();
  expect(subscriptions(db)).toMatchObject([{ endpoint: `${ENDPOINT}browser-2` }]);
  expect(await page.evaluate(() => localStorage.getItem("key"))).toBe(other);
});

test("blocked alerts say so, until the owner allows them", async ({ app, db, page }) => {
  savePublicKey(db, KEY);
  await standIn(page, "denied");
  await open(app, page);
  await turnOn(page).press("Enter");
  await expect(panel(page)).toContainText("Alerts from Dawnshift are blocked on this device.");
  await expect(panel(page).getByRole("button")).toHaveCount(0);
  await expect(focused(page)).toBeVisible();
  await checkLayout(page, "project");
  expect(subscriptions(db)).toEqual([]);

  // In the settings of the browser, from where they come back to the page.
  await page.evaluate(() => {
    Object.assign((window as unknown as { standIn: StandIn }).standIn, { permission: "default" });
    window.dispatchEvent(new Event("focus"));
  });
  await expect(turnOn(page)).toBeVisible();
});

test("a question for permission that is closed without an answer leaves alerts off", async ({
  app,
  db,
  page,
}) => {
  savePublicKey(db, KEY);
  await standIn(page, "default");
  await open(app, page);
  await turnOn(page).press("Enter");
  await expect(panel(page).getByRole("status")).toContainText("were not allowed");
  await expect(turnOn(page)).toBeFocused();
});

test("what keeps alerts from being turned on is said in words", async ({ app, db, page }) => {
  savePublicKey(db, KEY);
  await standIn(page);
  await open(app, page);
  const status = panel(page).getByRole("status");
  await page.evaluate(() => {
    const { subscribe } = PushManager.prototype;
    Object.assign(window, { subscribe });
    PushManager.prototype.subscribe = async () => {
      throw new Error("push service not available");
    };
  });
  await turnOn(page).press("Enter");
  await expect(status).toContainText("This browser could not set up alerts");
  await expect(status).toContainText("push service not available");
  await expect(turnOn(page)).toBeFocused();
  await checkLayout(page, "project");

  await page.evaluate(() => {
    Object.assign(PushManager.prototype, {
      subscribe: (window as unknown as { subscribe: unknown }).subscribe,
    });
  });
  let fails = true;
  await page.route("**/_serverFn/**", (route) =>
    fails && route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  await turnOn(page).press("Enter");
  await expect(status).toContainText("could not be saved");
  await expect(turnOn(page)).toBeFocused();
  fails = false;
  await turnOn(page).press("Enter");
  await expect(sendTest(page)).toBeVisible();

  fails = true;
  await turnOff(page).press("Enter");
  await expect(status).toContainText("could not be turned off");
  await expect(turnOff(page)).toBeFocused();
  expect(subscriptions(db)).toHaveLength(1);
});

test("a push service that Dawnshift does not know is refused in words", async ({
  app,
  db,
  page,
}) => {
  savePublicKey(db, KEY);
  await standIn(page);
  await open(app, page);
  await page.evaluate(() => {
    const { getSubscription, subscribe } = PushManager.prototype;
    PushManager.prototype.subscribe = async function (options) {
      const made = await subscribe.call(this, options);
      const json = { ...made.toJSON(), endpoint: "https://192.168.1.1/push" };
      return Object.assign(made, { toJSON: () => json });
    };
    PushManager.prototype.getSubscription = getSubscription;
  });
  await turnOn(page).press("Enter");
  await expect(panel(page).getByRole("status")).toContainText("does not know the push service");
  expect(subscriptions(db)).toEqual([]);
});

test("an iPhone without the page on its home screen is told how to put it there", async ({
  app,
  db,
  page,
}) => {
  savePublicKey(db, KEY);
  // Safari on an iPhone has none of this outside an app on the home screen, but tells that it is not one.
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "PushManager");
    Reflect.deleteProperty(window, "Notification");
    Object.assign(navigator, { standalone: false });
  });
  await open(app, page);
  await expect(panel(page)).toContainText("home screen");
  await expect(panel(page).getByRole("listitem")).toHaveCount(3);
  await expect(panel(page)).toContainText("Add to Home Screen");
  await expect(panel(page).getByRole("button")).toHaveCount(0);
  await checkLayout(page, "project");
});

test("a browser without alerts, and a runner that never started, are said", async ({
  app,
  db,
  page,
}) => {
  await standIn(page);
  await open(app, page);
  await expect(panel(page)).toContainText("once the runner has started");
  await expect(panel(page).getByRole("button")).toHaveCount(0);
  savePublicKey(db, KEY);
  await expect(turnOn(page)).toBeVisible();

  await page.addInitScript(() => Reflect.deleteProperty(window, "PushManager"));
  await page.reload();
  await expect(panel(page)).toContainText("This browser cannot show alerts.");
  await checkLayout(page, "project");
});

test("a panel that could not be read says so, and reads again on Retry", async ({
  app,
  db,
  page,
}) => {
  test.setTimeout(60_000);
  savePublicKey(db, KEY);
  await standIn(page);
  await app.start();
  let fails = true;
  // Rendered on the server, the page asks for the panel's part alone.
  await page.route("**/_serverFn/**", (route) =>
    fails ? route.fulfill({ status: 500 }) : route.fallback(),
  );
  await page.goto(`${app.url}/projects/caduceus`);
  await expect(panel(page)).toContainText("could not be read", { timeout: 20_000 });
  await expect(turnOn(page)).toHaveCount(0);
  await checkLayout(page, "project");
  fails = false;
  await panel(page).getByRole("button", { name: "Retry" }).press("Enter");
  await expect(turnOn(page)).toBeVisible();
  await expect(focused(page)).toBeVisible();
});

test.describe("on a device that is not paired", () => {
  test.use({ paired: false });

  test("the address of each alert leads through pairing to the right screen", async ({
    app,
    db,
    browser,
  }) => {
    test.setTimeout(60_000);
    // Saved and sent as the runner does it, for a device that has alerts.
    pairedDevice(app.dataDir, "iPhone");
    saveSubscription(db, 1, { endpoint: ENDPOINT, keys: { p256dh: "p", auth: "a" } });
    const sent: Alert[] = [];
    const alerts = new Alerts(db, async (_, alert) => {
      sent.push(alert);
      return "sent";
    });
    const send = async (id: number) => {
      const run = readRun(db, id)?.run;
      if (!run) throw new Error(`there is no run ${id}`);
      write(db, () => saveAlerts(db, run));
      alerts.look();
      await expect.poll(() => sent.length).toBe(id);
    };
    await send(addRun(db, { status: "merged", ended_at: 1, feature_id: "F2.3" }));
    ask(db);
    await send(2);
    write(db, () => db.prepare("UPDATE runs SET status = 'stopped', ended_at = 2").run());
    await send(getStuck(db, "The tests cannot run.", "F2.7"));

    await app.start();
    const lands = [
      { url: "/runs/1", heading: "Run", words: "F2.3" },
      { url: "/waiting", heading: "Waiting", words: "F2.7" },
      { url: "/runs/3", heading: "Run", words: "F2.7" },
    ];
    expect(sent.map(({ url }) => url)).toEqual(lands.map(({ url }) => url));
    for (const { url, heading, words } of lands) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(app.url + url);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pair this device");
      await page.getByLabel("Name of this device").fill("iPhone");
      await page.getByLabel("Code", { exact: true }).fill(createPairingCode(db));
      await page.getByRole("button", { name: "Pair this device" }).click();
      await expect(page).toHaveURL(app.url + url);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
      await expect(page.getByRole("main")).toContainText(words);
      // And without it, once the device is paired.
      await page.goto(app.url + url);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
      await context.close();
    }
  });
});
