// The real sender, against a push service of the test's own that opens what it gets as a browser would.
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
} from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Alert } from "../../core/contract.ts";
import { pushKeys } from "./keys.ts";
import { pushSender } from "./send.ts";

let dir: string;
let server: Server;
let origin: string;
let got: { url: string | undefined; headers: IncomingHttpHeaders; body: Buffer }[];
let reply: { status: number; headers?: Record<string, string>; text?: string };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-send-"));
  got = [];
  reply = { status: 201 };
  server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part);
    got.push({ url: request.url, headers: request.headers, body: Buffer.concat(parts) });
    response.writeHead(reply.status, reply.headers).end(reply.text);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true });
});

const browser = createECDH("prime256v1");
const p256dh = browser.generateKeys("base64url");
const auth = randomBytes(16);
const subscription = () => ({
  endpoint: `${origin}/push/one`,
  keys: { p256dh, auth: auth.toString("base64url") },
});
const ALERT: Alert = {
  title: "F1.1 is stuck",
  body: "Hot drinks ☕",
  url: "/runs/1",
  tag: "alert-1",
};

/** Opens a message as RFC 8188 and RFC 8291 have the browser do it. */
function decrypt(body: Buffer): string {
  const salt = body.subarray(0, 16);
  const length = body.readUInt8(20);
  const sender = body.subarray(21, 21 + length);
  const sealed = body.subarray(21 + length);
  const derive = (secret: Uint8Array, salt: Uint8Array, info: Buffer, size: number) =>
    Buffer.from(hkdfSync("sha256", secret, salt, info, size));
  const about = Buffer.concat([Buffer.from("WebPush: info\0"), browser.getPublicKey(), sender]);
  const secret = derive(browser.computeSecret(sender), auth, about, 32);
  const key = derive(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = derive(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  const opened = createDecipheriv("aes-128-gcm", key, nonce).setAuthTag(sealed.subarray(-16));
  const text = Buffer.concat([opened.update(sealed.subarray(0, -16)), opened.final()]);
  // It ends with a mark, and zeros behind that.
  return text.subarray(0, text.lastIndexOf(2)).toString();
}

test("an alert arrives as it was, sealed for the browser and signed with the runner's key", async () => {
  const keys = pushKeys(dir);
  expect(await pushSender(keys)(subscription(), ALERT)).toBe("sent");
  expect(got).toHaveLength(1);
  const [{ url, headers, body }] = got as [(typeof got)[0]];
  expect(url).toBe("/push/one");
  expect(body.toString("latin1")).not.toContain("stuck");
  expect(JSON.parse(decrypt(body))).toEqual(ALERT);
  expect(headers).toMatchObject({
    "content-encoding": "aes128gcm",
    urgency: "high",
    topic: "alert-1",
  });

  const [, token = "", key = ""] =
    /^vapid t=(.+), ?k=(.+)$/.exec(headers.authorization ?? "") ?? [];
  expect(key).toBe(keys.publicKey);
  const [header, claims, signature = ""] = token.split(".");
  const point = Buffer.from(key, "base64url");
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: point.subarray(1, 33).toString("base64url"),
    y: point.subarray(33).toString("base64url"),
  };
  const signed = verify(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  expect(signed).toBe(true);
  const { aud, sub, exp } = JSON.parse(Buffer.from(claims ?? "", "base64url").toString());
  expect(aud).toBe(origin);
  // Apple refuses a token without an address in it, and one that lasts more than a day.
  expect(sub).toMatch(/^https:\/\//);
  expect(exp * 1000 - Date.now()).toBeGreaterThan(0);
  expect(exp * 1000 - Date.now()).toBeLessThanOrEqual(24 * 60 * 60_000);
});

test.each([404, 410])("an answer of %i says that the subscription is gone", async (status) => {
  reply = { status };
  expect(await pushSender(pushKeys(dir))(subscription(), ALERT)).toBe("gone");
});

test.each([400, 403, 429, 500, 503])(
  "an answer of %i is an error that names it",
  async (status) => {
    reply = { status, text: '{"reason":"TooManyRequests"}' };
    const sending = pushSender(pushKeys(dir))(subscription(), ALERT);
    await expect(sending).rejects.toThrow(`the push service answered ${status}: {"reason"`);
  },
);

test("a redirect is not followed", async () => {
  reply = { status: 307, headers: { Location: `${origin}/elsewhere` } };
  await expect(pushSender(pushKeys(dir))(subscription(), ALERT)).rejects.toThrow("answered 307");
  expect(got.map(({ url }) => url)).toEqual(["/push/one"]);
});

test("a push service that cannot be reached is named, without the secret part of the address", async () => {
  server.close();
  const sending = pushSender(pushKeys(dir))(subscription(), ALERT);
  await expect(sending).rejects.toThrow(`${new URL(origin).host} could not be reached`);
  await expect(sending).rejects.not.toThrow("/push/one");
});

test("the keys are made once, and only the owner's account can read them", () => {
  const keys = pushKeys(dir);
  expect(pushKeys(dir)).toEqual(keys);
  expect(readdirSync(dir)).toEqual(["push-keys.json"]);
  expect(statSync(join(dir, "push-keys.json")).mode & 0o777).toBe(0o600);
  const other = mkdtempSync(join(tmpdir(), "dawnshift-send-"));
  expect(pushKeys(other).privateKey).not.toBe(keys.privateKey);
  rmSync(other, { recursive: true });
});

test("keys that cannot be used are named, and not replaced", () => {
  const path = join(dir, "push-keys.json");
  writeFileSync(path, '{"publicKey":"made up"}');
  expect(() => pushKeys(dir)).toThrow(`cannot use ${path}`);
  expect(readFileSync(path, "utf8")).toBe('{"publicKey":"made up"}');
});
