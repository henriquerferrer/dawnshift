// What only shows when the built app runs. The build is the test's own, so no other needs to be there.
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { App, freePort } from "../e2e/app.ts";
import { addProject, addRun, pairedDevice } from "../e2e/seed.ts";
import { DEVICE_COOKIE } from "../src/app/auth/cookie.ts";
import { askApp } from "../src/cli/health.ts";
import { sendCommand } from "../src/core/commands.ts";
import { MIGRATIONS } from "../src/core/db/migrations/index.ts";
import { type Db, openDb, write } from "../src/core/db/open.ts";
import { createPairingCode } from "../src/core/devices.ts";
import { databasePath } from "../src/core/settings.ts";
import { build, copyProject } from "./build.ts";

let copy: string;
let app: App;
let db: Db;
let functions: { id: string; name: string }[];

beforeAll(async () => {
  copy = copyProject();
  const { status, output } = build(copy);
  if (status !== 0) throw new Error(output);
  functions = JSON.parse(readFileSync(join(copy, ".output/server-functions.json"), "utf8"));
  app = new App(await freePort(), copy);
  db = openDb(databasePath(app.dataDir), "normal");
  // It logs less when it finds itself in a test.
  await app.start({ NODE_ENV: "production", TEST: "" });
}, 120_000);

afterAll(async () => {
  await app?.kill();
  db?.close();
  if (app) rmSync(app.dataDir, { recursive: true });
  if (copy) rmSync(copy, { recursive: true });
});

test("the health check passes in production, and asks by the app's own address", async () => {
  const { port } = app;
  const version = expect.stringMatching(/^0\.0\.0\+[0-9a-f]{12}$/);
  const answer = await askApp({ port, origin: app.url });
  expect(answer).toEqual({ status: 200, health: { ok: true, version, schema: MIGRATIONS.length } });
  expect(await askApp({ port, origin: "https://other.example.ts.net" })).toEqual({ status: 403 });
  expect(await askApp({ port: await freePort(), origin: app.url })).toBeUndefined();
});

/** Calls a server function as a page of the app does. */
function call(
  name: string,
  init: RequestInit & { headers?: Record<string, string> } = {},
  query = "",
) {
  const id = functions.find((fn) => fn.name === name)?.id;
  return fetch(`${app.url}/_serverFn/${id}${query}`, {
    ...init,
    headers: { Origin: app.url, "x-tsr-serverFn": "true", ...init.headers },
  });
}

/** Start answers 200 for a function that threw too, or whose data was refused. */
async function outcome(answer: Response) {
  const text = await answer.text();
  if (answer.status === 405) return { how: "wants a POST", text };
  return { how: answer.ok && !text.includes('"k":["error"') ? "ran" : "failed", text };
}

/** Tells whether another program than this one has written anything since. */
const dataVersion = () => db.pragma("data_version", { simple: true });

test("no server function that answers a GET writes", async () => {
  const cookie = { Cookie: `${DEVICE_COOKIE}=${pairedDevice(app.dataDir)}` };
  addProject(app.dataDir);
  const data: Record<string, string | number> = {
    getProject: "caduceus",
    getRun: addRun(db, { status: "stopped", ended_at: 1 }),
    getAnswer: sendCommand(db, "refresh"),
  };
  const answers = new Map<string, string>();
  for (const { name } of functions) {
    const before = dataVersion();
    const given = data[name];
    const query = given === undefined ? "" : `?payload=${encodeURIComponent(sent(plain(given)))}`;
    answers.set(name, (await outcome(await call(name, { headers: cookie }, query))).how);
    expect(dataVersion(), `${name} wrote something`).toBe(before);
  }
  // One that failed may write when it works: a GET function that needs data has to be given some here.
  expect([...answers].filter(([, how]) => how === "failed")).toEqual([]);
  expect(answers.get("pair")).toBe("wants a POST");
  expect(answers.get("getRunner")).toBe("ran");
  expect(answers.get("getWaiting")).toBe("ran");
  expect(answers.get("answerQuestion")).toBe("wants a POST");
  expect(answers.get("undoAnswer")).toBe("wants a POST");
  for (const name of Object.keys(data)) expect(answers.get(name), name).toBe("ran");
  expect(answers.get("getAlerts")).toBe("ran");
  for (const name of ["startRun", "refreshFeatures", "stopRun", "retryRun", "settle"]) {
    expect(answers.get(name), name).toBe("wants a POST");
  }
  for (const name of ["turnOnAlerts", "turnOffAlerts", "sendTestAlert"]) {
    expect(answers.get(name), name).toBe("wants a POST");
  }
});

/** The data of a call, the way Start's client sends it. */
const sent = (data: unknown) => JSON.stringify({ t: object(0, { data }), f: 63, m: [] });
const plain = (value: string | number) => ({ t: typeof value === "string" ? 1 : 0, s: value });
const object = (id: number, entries: Record<string, unknown>) => ({
  t: 10,
  i: id,
  p: { k: Object.keys(entries), v: Object.values(entries) },
  o: 0,
});
const body = (fields: Record<string, string | number>) =>
  sent(object(1, Object.fromEntries(Object.entries(fields).map(([key, at]) => [key, plain(at)]))));

const pair = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
  call("pair", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: body(fields),
  });

test("wrong tries are counted for the address in X-Forwarded-For", async () => {
  const code = createPairingCode(db);
  const from = async (address: string, typed: string) =>
    (await pair({ code: typed, name: "iPad" }, { "X-Forwarded-For": address })).text();
  for (let tries = 0; tries < 5; tries++) {
    expect(await from("100.64.0.9", "WRONGWRN")).toContain("wrong_code");
  }
  expect(await from("100.64.0.9", code)).toContain("too_many_tries");
  const owner = await from("100.64.0.1", code);
  expect(owner).not.toMatch(/too_many_tries|wrong_code|"k":\["error"/);
  expect(owner).toContain('"ok"');
});

test("neither the code nor the token is in the log or in the database", async () => {
  const code = createPairingCode(db);
  const unused = createPairingCode(db);
  // Refused for its name, and then for its code: a complaint could name what was sent.
  const refused = await outcome(await pair({ code, name: "" }));
  expect(refused).toMatchObject({ how: "failed", text: expect.stringContaining("too_small") });
  expect(await (await pair({ code: `${code}X`, name: "iPhone" })).text()).toContain("wrong_code");

  const before = dataVersion();
  const answer = await pair({ code, name: "iPhone" });
  const token = /^dawnshift_device=([\w-]{43});/.exec(answer.headers.get("Set-Cookie") ?? "")?.[1];
  if (!token) throw new Error(`no token: ${answer.status} ${await answer.text()}`);
  expect(await answer.text()).not.toContain(token);
  expect(dataVersion()).not.toBe(before);
  // The token is the right one, so what is looked for below is what must not be there.
  const headers = { Cookie: `${DEVICE_COOKIE}=${token}` };
  expect((await outcome(await call("getRunner", { headers }))).how).toBe("ran");

  expect(app.output).toContain("Listening");
  const files = readdirSync(app.dataDir).map((name) => join(app.dataDir, name));
  // SQLite keeps the latest changes in a second file.
  expect(files.length).toBeGreaterThan(2);
  const saved = files.map((file) => readFileSync(file, "latin1")).join("");
  expect(saved).toContain("iPhone");
  for (const secret of [code, unused, token]) {
    expect(app.output).not.toContain(secret);
    expect(saved).not.toContain(secret);
  }
});

test("a paired device answers a question and takes the answer back, and what is no answer is refused", async () => {
  write(db, () => {
    db.exec(`
      INSERT INTO runs
        (project_id, feature_id, feature_title, feature_body, stage, status, started_at)
      VALUES ('example', 'F1.1', 'Drinks', '', 'build', 'waiting_answer', 1);
      INSERT INTO questions (run_id, tool_use_id, prompt, options, asked_at)
      VALUES (1, 'toolu_1', 'Tea or coffee?', '[{"label":"Tea","description":"Hot"}]', 1);
    `);
  });
  const answer = () => db.prepare("SELECT answer FROM questions").pluck().get();
  const cookie = { Cookie: `${DEVICE_COOKIE}=${pairedDevice(app.dataDir)}` };
  const post = async (name: string, fields: Record<string, string | number>, device = cookie) => {
    const headers = { "Content-Type": "application/json", ...device };
    return outcome(await call(name, { method: "POST", headers, body: body(fields) }));
  };

  const waiting = await outcome(await call("getWaiting", { headers: cookie }));
  expect(waiting).toMatchObject({ how: "ran", text: expect.stringContaining("Tea or coffee?") });
  for (const fields of [{ id: 1, text: " " }, { id: 1, text: "x".repeat(2001) }, { id: 1 }]) {
    expect((await post("answerQuestion", fields)).how).toBe("failed");
  }
  const refused = await post("answerQuestion", { id: 1, option: "Cocoa" });
  expect(refused).toMatchObject({ how: "ran", text: expect.stringContaining("not_offered") });
  const stranger = await post("answerQuestion", { id: 1, option: "Tea" }, { Cookie: "" });
  expect(stranger.text).toBe("Unauthorized");
  expect(answer()).toBeNull();

  expect((await post("answerQuestion", { id: 1, option: "Tea" })).how).toBe("ran");
  expect(answer()).toBe("Tea");
  expect((await post("undoAnswer", { id: 1 })).how).toBe("ran");
  expect(answer()).toBeNull();
});
