import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { type AddressInfo, connect, createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { Health } from "../src/core/contract.ts";
import { MIGRATIONS } from "../src/core/db/migrations/index.ts";
import { type App, freePort, test } from "./app.ts";

async function health(app: App): Promise<Health> {
  const response = await fetch(`${app.url}/api/health`);
  expect(response.status).toBe(200);
  return Health.parse(await response.json());
}

function answers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 1000 });
    const end = (answered: boolean) => {
      socket.destroy();
      resolve(answered);
    };
    socket.on("connect", () => end(true));
    socket.on("error", () => end(false));
    socket.on("timeout", () => end(false));
  });
}

async function whichAnswer(hosts: string[], port: number): Promise<string[]> {
  const answered = await Promise.all(hosts.map((host) => answers(host, port)));
  return hosts.filter((_, index) => answered[index]);
}

/** The addresses besides 127.0.0.1 at which a program that listens everywhere is reached. */
async function otherAddresses(): Promise<string[]> {
  const addresses = Object.values(networkInterfaces())
    .flatMap((list) => (list ?? []).map(({ address }) => address))
    .filter((address) => address !== "127.0.0.1");
  const everywhere = createServer().listen(0);
  await once(everywhere, "listening");
  const { port } = everywhere.address() as AddressInfo;
  const reached = await whichAnswer(addresses, port);
  everywhere.close();
  return reached;
}

test("health gives the version and the schema, and the same after a kill and a restart", async ({
  app,
}) => {
  await app.start();
  const before = await health(app);
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  const commit = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { encoding: "utf8" });
  expect(before).toEqual({
    ok: true,
    version: `${version}+${commit.trim()}`,
    schema: MIGRATIONS.length,
  });

  await app.kill();
  expect(await answers("127.0.0.1", app.port)).toBe(false);
  await app.start();
  expect(await health(app)).toEqual(before);
});

test("speaks plain http when it inherits a certificate for Nitro", async ({ app }) => {
  // Nitro would read these as files and fail to start; with real ones it would serve https.
  await app.start({ NITRO_SSL_CERT: "certificate", NITRO_SSL_KEY: "key" });
  await health(app);
});

for (const name of [
  "nothing",
  "HOST",
  "PORT",
  "NITRO_HOST",
  "NITRO_PORT",
  "NITRO_UNIX_SOCKET",
] as const) {
  test(`listens on 127.0.0.1 and the port from the settings when it inherits ${name}`, async ({
    app,
  }) => {
    const otherPort = await freePort();
    const socket = join(app.dataDir, "other.sock");
    const inherited = {
      nothing: {},
      HOST: { HOST: "0.0.0.0" },
      PORT: { PORT: String(otherPort) },
      NITRO_HOST: { NITRO_HOST: "0.0.0.0" },
      NITRO_PORT: { NITRO_PORT: String(otherPort) },
      NITRO_UNIX_SOCKET: { NITRO_UNIX_SOCKET: socket },
    }[name];

    await app.start(inherited);
    await health(app);

    const others = await otherAddresses();
    expect(others).not.toEqual([]);
    expect(await whichAnswer(others, app.port)).toEqual([]);
    expect(await answers("127.0.0.1", otherPort)).toBe(false);
    expect(existsSync(socket)).toBe(false);
  });
}

test("the first page shows the name with a clean console and no request to another host", async ({
  app,
  page,
}) => {
  await app.start();
  const complaints: string[] = [];
  const hosts = new Set<string>();
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) complaints.push(message.text());
  });
  page.on("pageerror", (error) => complaints.push(String(error)));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol !== "data:") hosts.add(url.host);
  });

  const response = await page.goto(app.url);
  expect(await response?.text()).toContain("Waiting</h1>");
  await page.waitForLoadState("networkidle");

  await expect(page).toHaveTitle("Waiting · Dawnshift");
  await expect(page.getByText("Dawnshift", { exact: true })).toBeVisible();
  // React has taken over the page, so a hydration problem would have been reported by now.
  expect(
    await page.evaluate(() => Object.keys(document).some((key) => key.startsWith("__react"))),
  ).toBe(true);
  expect(complaints).toEqual([]);
  expect([...hosts]).toEqual([`127.0.0.1:${app.port}`]);
});

test("the built app is set in Inter, from a file of its own", async ({ app, page }) => {
  await app.start();
  const fonts: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "font") fonts.push(request.url());
  });
  await page.goto(app.url);
  await page.waitForLoadState("networkidle");
  await expect(page.locator("body")).toHaveCSS("font-family", /^"Inter Variable"/);
  expect(fonts.length).toBeGreaterThan(0);
  for (const font of fonts) expect(font).toContain(`${app.url}/`);
});
