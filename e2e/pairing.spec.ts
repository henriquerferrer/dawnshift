// Who gets in. These tests ask the built app for each page, server route and server function there
// is, by the lists that the build leaves behind: a new one is covered without a change here.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { type AnyRoute, createRouter } from "@tanstack/react-router";
import { DEVICE_COOKIE } from "../src/app/auth/cookie.ts";
import { signal } from "../src/core/changes.ts";
import { type Db, openDb, write } from "../src/core/db/open.ts";
import { createPairingCode, listDevices } from "../src/core/devices.ts";
import { databasePath } from "../src/core/settings.ts";
import { type App, test as base, deviceCookie } from "./app.ts";
import { readRouteTree } from "./route-tree.ts";
import { pairedDevice, seed } from "./seed.ts";
import { checkLayout } from "./surface-contract.ts";

const ROUTES = Object.values(createRouter({ routeTree: await readRouteTree() }).routesById)
  .map((route) => route as AnyRoute)
  .filter((route) => !route.isRoot)
  .map(({ fullPath, options: { staticData } }) => ({
    kind: staticData?.kind,
    address: staticData?.sample ?? fullPath.replace(/(?<=.)\/$/, "").replace(/\$\w*/g, "1"),
  }));
const FUNCTIONS: { id: string; name: string }[] = JSON.parse(
  readFileSync(".output/server-functions.json", "utf8"),
);
const OPEN = ["/pair", "/api/health"];
const functionAt = (name: string) => {
  const found = FUNCTIONS.find((fn) => fn.name === name);
  if (!found) throw new Error(`the build has no server function ${name}`);
  return `/_serverFn/${found.id}`;
};

const test = base.extend<{ db: Db }>({
  db: async ({ app }, use) => {
    const db = openDb(databasePath(app.dataDir), "normal");
    await use(db);
    db.close();
  },
});
test.use({ paired: false });
test.describe.configure({ mode: "parallel" });

type Answer = { status: number; location: string | undefined; body: string };

const open = (app: App, path: string, method: string, headers: Record<string, string>) =>
  new Promise<IncomingMessage>((done, fail) => {
    // Unlike `fetch`, this sends any `Host` and `Origin`, and follows no redirect.
    request(app.url + path, { method, headers }, done)
      .on("error", fail)
      .end();
  });

async function ask(
  app: App,
  path: string,
  { method = "GET", ...headers }: Record<string, string> = {},
): Promise<Answer> {
  const response = await open(app, path, method, headers);
  let body = "";
  for await (const chunk of response.setEncoding("utf8")) body += chunk;
  return { status: response.statusCode ?? 0, location: response.headers.location, body };
}

/** What a browser adds to a request that a page of the app makes. */
const fromPage = (app: App) => ({ Origin: app.url, "Sec-Fetch-Site": "same-origin" });
const asDevice = (token: string) => ({ Cookie: `${DEVICE_COOKIE}=${token}` });

test("the lists from the build hold what the tests below rely on", () => {
  // An unknown server function is refused too, so an empty or a wrong list would go unnoticed.
  expect(FUNCTIONS.map(({ name }) => name)).toEqual(expect.arrayContaining(["pair", "getRunner"]));
  const addresses = ROUTES.map(({ address }) => address);
  expect(addresses).toEqual(expect.arrayContaining([...OPEN, "/", "/runs/1", "/api/events"]));
});

test("without a cookie, each page leads to /pair and tells nothing of itself", async ({ app }) => {
  await app.start();
  const pages = ROUTES.filter(({ kind }) => kind === "page").map(({ address }) => address);
  for (const address of [...pages, "/nowhere", "/pair/nowhere", "/runs/1?tab=log"]) {
    if (OPEN.includes(address)) continue;
    const location = `/pair?to=${encodeURIComponent(address)}`;
    expect(await ask(app, address), address).toEqual({ status: 307, location, body: "" });
    expect((await ask(app, address, { ...fromPage(app), method: "POST" })).status).toBe(401);
  }
});

test("without a cookie, each server route and server function gets 401", async ({ app }) => {
  await app.start();
  const routes = ROUTES.filter(({ kind }) => kind !== "page").map(({ address }) => address);
  const functions = FUNCTIONS.map(({ name }) => functionAt(name));
  const open = [...OPEN, functionAt("pair")];
  for (const address of [...routes, ...functions, "/api/nowhere", "/_serverFn/nothing"]) {
    if (open.includes(address)) continue;
    for (const method of ["GET", "POST", "PUT", "DELETE"]) {
      for (const cookie of [{}, asDevice("made-up"), asDevice("")]) {
        const { status, body } = await ask(app, address, { ...fromPage(app), ...cookie, method });
        expect([status, body], `${method} ${address}`).toEqual([401, "Unauthorized"]);
      }
    }
  }
});

test("what is on the list answers without a cookie, and the rest does with one", async ({
  app,
}) => {
  const token = pairedDevice(app.dataDir);
  await app.start();
  for (const address of OPEN) expect((await ask(app, address)).status, address).toBe(200);
  const pairing = await ask(app, functionAt("pair"), { ...fromPage(app), method: "POST" });
  // It asks for a code and a name, so it was reached.
  expect(pairing.status).not.toBe(401);

  const device = { ...fromPage(app), ...asDevice(token) };
  expect((await ask(app, "/waiting", device)).status).toBe(200);
  const runner = await ask(app, functionAt("getRunner"), device);
  expect([runner.status, runner.body]).toEqual([200, expect.stringContaining("alive")]);
});

/** The answer of `getRunner`, as Start writes it into a page. */
const ITS_ANSWER = /\balive:!?[01]/;

test("/pair holds nothing from the private server function that the root loader calls", async ({
  app,
}) => {
  const token = pairedDevice(app.dataDir);
  await app.start();
  // The root loader does call one, on this page too: a paired device gets its answer.
  expect((await ask(app, "/pair", asDevice(token))).body).toMatch(ITS_ANSWER);
  const { status, body } = await ask(app, "/pair");
  expect(status).toBe(200);
  expect(body).toContain("Pair this device</h1>");
  expect(body).not.toMatch(ITS_ANSWER);
});

test("a write needs the app's own Origin, whatever else it says", async ({ app, db }) => {
  await app.start();
  const token = pairedDevice(app.dataDir);
  const before = db.pragma("data_version");
  const foreign = "https://evil.example";
  for (const address of [functionAt("pair"), functionAt("getRunner"), "/api/events", "/waiting"]) {
    for (const headers of [
      {},
      { "Sec-Fetch-Site": "same-origin" },
      { Origin: foreign },
      { Origin: foreign, "Sec-Fetch-Site": "same-origin" },
      { Origin: "null", "Sec-Fetch-Site": "same-origin" },
      { Referer: `${app.url}/waiting` },
    ]) {
      const answer = await ask(app, address, { ...asDevice(token), ...headers, method: "POST" });
      expect(answer.status, `${address} ${JSON.stringify(headers)}`).toBe(403);
    }
  }
  expect(db.pragma("data_version")).toEqual(before);
});

test("a server function that only reads refuses a request from another site", async ({ app }) => {
  const token = pairedDevice(app.dataDir);
  await app.start();
  const headers = { ...asDevice(token), "Sec-Fetch-Site": "cross-site" };
  expect((await ask(app, functionAt("getRunner"), headers)).status).toBe(403);
});

test("the app answers to its own address alone, and X-Forwarded-Host changes nothing", async ({
  app,
}) => {
  const token = pairedDevice(app.dataDir);
  app.setOrigin("https://mini.example.ts.net");
  await app.start();
  const own = { Host: "mini.example.ts.net", ...asDevice(token) };
  const evil = "evil.example";
  for (const address of ["/waiting", "/pair", "/api/health"]) {
    expect((await ask(app, address, own)).status, address).toBe(200);
    expect((await ask(app, address, { ...own, "X-Forwarded-Host": evil })).status).toBe(200);
  }
  // Start answers the last two before any middleware runs.
  const others = [functionAt("pair"), "/nowhere", "//nowhere", "/_serverFn/"];
  const addresses = [...ROUTES.map(({ address }) => address), ...others];
  for (const address of addresses) {
    // The last is where the app listens, which only `just dev` takes for its address.
    for (const host of [evil, "mini.example.ts.net.evil.example", new URL(app.url).host]) {
      const headers = { ...own, Host: host, "X-Forwarded-Host": "mini.example.ts.net" };
      expect((await ask(app, address, headers)).status, `${host}${address}`).toBe(403);
    }
  }
});

/** Runs the `dawnshift` command on the app's data. */
function dawnshift(app: App, ...args: string[]): string {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [resolve("src/cli/main.ts"), ...args],
    { encoding: "utf8", env: { ...process.env, DAWNSHIFT_DATA_DIR: app.dataDir } },
  );
  expect(stderr).toBe("");
  expect(status).toBe(0);
  return stdout;
}

test("a removed device is refused at once, and its open stream closes without a signal", async ({
  app,
  db,
}) => {
  const token = pairedDevice(app.dataDir, "Old phone");
  const other = pairedDevice(app.dataDir, "New phone");
  await app.start();
  const listen = async (device: string) => {
    const stream = await open(app, "/api/events", "GET", asDevice(device));
    const heard = { status: stream.statusCode, text: "", closed: false };
    stream.setEncoding("utf8").on("data", (chunk) => {
      heard.text += chunk;
    });
    stream.on("close", () => {
      heard.closed = true;
    });
    return heard;
  };
  const [removed, kept] = [await listen(token), await listen(other)];
  expect(removed.status).toBe(200);
  const sent = (id: string) => write(db, () => signal(db, "run", id));
  sent("before");
  await expect.poll(() => removed.text).toContain('"before"');

  const id = listDevices(db).find(({ name }) => name === "Old phone")?.id;
  dawnshift(app, "devices", "remove", String(id));
  sent("after");
  expect((await ask(app, "/waiting", asDevice(token))).status).toBe(307);
  expect((await ask(app, "/api/events", asDevice(token))).status).toBe(401);
  await expect.poll(() => removed.closed, { timeout: 5000 }).toBe(true);
  expect(removed.text).not.toContain('"after"');
  await expect.poll(() => kept.text).toContain('"after"');
  expect(kept.closed).toBe(false);
});

const code = (page: Page) => page.getByLabel("Code", { exact: true });
const deviceName = (page: Page) => page.getByLabel("Name of this device");
const submit = (page: Page) => page.getByRole("button", { name: "Pair this device" });

test("an unpaired visitor to /runs/1 enters a code and ends there", async ({
  app,
  db,
  context,
  page,
}) => {
  seed(app.dataDir, "empty");
  await app.start();
  const complaints: string[] = [];
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) complaints.push(message.text());
  });
  await page.goto(`${app.url}/runs/1`);
  await expect(page).toHaveURL(`${app.url}/pair?to=%2Fruns%2F1`);
  await expect(page).toHaveTitle("Pair this device · Dawnshift");
  await page.waitForLoadState("networkidle");
  // It asks for nothing that it may not have, and does not take that for a lost connection.
  await expect(page.getByText(/Reconnecting|could not be read/)).toHaveCount(0);
  expect(complaints).toEqual([]);

  await deviceName(page).fill("My iPhone");
  await code(page).fill("WRONGWRN");
  await submit(page).click();
  await expect(page.getByText("This code does not work.")).toBeVisible();
  await expect(page.getByText("run dawnshift pair again")).toBeVisible();
  await expect(deviceName(page)).toHaveValue("My iPhone");
  await expect(code(page)).toBeFocused();
  await checkLayout(page, "none");

  const printed = /^ {2}(\S{8})$/m.exec(dawnshift(app, "pair"))?.[1] ?? "";
  await code(page).fill(printed);
  await code(page).press("Enter");
  await expect(page).toHaveURL(`${app.url}/runs/1`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Run");
  expect(listDevices(db).map(({ name }) => name)).toEqual(["My iPhone"]);

  const cookie = (await context.cookies()).find(({ name }) => name === DEVICE_COOKIE);
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  const days = ((cookie?.expires ?? 0) - Date.now() / 1000) / (24 * 60 * 60);
  expect(Math.round(days)).toBe(365);
  await page.reload();
  await expect(page).toHaveURL(`${app.url}/runs/1`);
});

for (const to of [
  "https://evil.example/",
  "//evil.example",
  "/\\evil.example",
  "javascript:alert(1)",
]) {
  test(`a return address of ${to} is ignored`, async ({ app, db, page }) => {
    await app.start();
    await page.goto(`${app.url}/pair?to=${encodeURIComponent(to)}`);
    await deviceName(page).fill("iPad");
    await code(page).fill(createPairingCode(db));
    await submit(page).click();
    await expect(page).toHaveURL(`${app.url}/waiting`);
  });
}

test("the form says what is missing, waits after too many tries, and says when it fails", async ({
  app,
  db,
  page,
}) => {
  await app.start();
  await page.goto(`${app.url}/pair`);
  await submit(page).click();
  await expect(page.getByText("Enter the code that dawnshift pair printed.")).toBeVisible();
  await expect(code(page)).toBeFocused();
  await code(page).fill("WRONGWRN");
  await submit(page).click();
  await expect(page.getByText("Enter a name for this device.")).toBeVisible();
  await expect(deviceName(page)).toBeFocused();
  await deviceName(page).fill("iPad");

  let fails = true;
  await page.route("**/_serverFn/**", (route) =>
    fails ? route.fulfill({ status: 502 }) : route.fallback(),
  );
  await submit(page).press("Enter");
  await expect(page.getByText("Dawnshift could not be reached. Try again.")).toBeVisible();
  await expect(submit(page)).toBeFocused();
  await expect(code(page)).toHaveValue("WRONGWRN");
  fails = false;

  for (let tries = 0; tries < 5; tries++) {
    const answered = page.waitForResponse("**/_serverFn/**");
    await submit(page).press("Enter");
    await answered;
    await expect(page.getByText("This code does not work.")).toBeVisible();
    await expect(submit(page)).toBeEnabled();
  }
  await code(page).fill(createPairingCode(db));
  await submit(page).click();
  await expect(
    page.getByText("Too many wrong codes. Wait a minute, then try again."),
  ).toBeVisible();
  await expect(deviceName(page)).toHaveValue("iPad");
  expect(listDevices(db)).toEqual([]);
});

test("a tab in a pasted name becomes a space", async ({ app, db, page }) => {
  await app.start();
  await page.goto(`${app.url}/pair`);
  await code(page).fill(createPairingCode(db));
  await deviceName(page).fill("Work\tlaptop");
  await submit(page).click();
  await expect(page).toHaveURL(`${app.url}/waiting`);
  expect(listDevices(db).map(({ name }) => name)).toEqual(["Work laptop"]);
});

test("a device that is paired already sees no failure on /pair", async ({ app, context, page }) => {
  await context.addCookies([deviceCookie(pairedDevice(app.dataDir))]);
  await app.start();
  await page.goto(`${app.url}/pair`);
  await expect(submit(page)).toBeEnabled();
  await checkLayout(page, "none");
});
