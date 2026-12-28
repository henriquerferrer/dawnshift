// The gate: the one thing an agent's container can talk to. It passes on connections to the hosts
// a project allows, and requests to Claude, which get the real login here. It runs in a container
// of its own, from a copy in the agent image, so it imports nothing but Node.

import { lookup } from "node:dns/promises";
import { readFileSync } from "node:fs";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { request } from "node:https";
import { BlockList, connect, isIPv4, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";

export const GATE = "gate";
export const GATE_PORT = 8080;
/** The login that agents have. Only the gate accepts it. */
export const MADE_UP_TOKEN = "sk-ant-oat01-made-up-by-dawnshift";
/** Where the gate finds the real one. */
export const TOKEN_FILE = "/run/claude-token";

const CLAUDE = "api.anthropic.com";
/** What an agent may ask of Claude. Claude Code adds the `beta`. */
const PATHS = ["/v1/messages", "/v1/messages/count_tokens"].flatMap((path) => [
  path,
  `${path}?beta=true`,
]);
/** The largest request, in bytes. Claude's own limit is 32 MB. */
const SIZE_LIMIT = 64 * 1024 * 1024;

/**
 * GitHub and Claude, with every name below these. Dawnshift alone talks to GitHub, and requests to
 * Claude take the other way through the gate.
 */
const NEVER = [
  ...["github.com", "githubusercontent.com", "githubassets.com", "githubapp.com"],
  ...["github.dev", "github.io", "ghcr.io"],
  ...["anthropic.com", "claude.ai", "claude.com"],
];

/** Why a host cannot be allowed, or undefined when it can. */
export function hostProblem(host: string): string | undefined {
  // The last part begins with a letter, which no form of an IP address does.
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(host) || host.length > 253) {
    return `${host} is not a host name in small letters`;
  }
  const never = NEVER.some((name) => host === name || host.endsWith(`.${name}`));
  return never ? `${host} is never allowed` : undefined;
}

const NOT_PUBLIC = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  NOT_PUBLIC.addSubnet(network, bits);
}

/** Whether the gate connects to an address. It uses IPv4 only. */
export function isPublic(address: string): boolean {
  return isIPv4(address) && !NOT_PUBLIC.check(address);
}

/** The longest first message of a TLS connection that is read, in bytes. */
const HELLO_LIMIT = 64 * 1024;

/**
 * The host that a TLS connection is for, from the first bytes of it. Undefined when there are too
 * few yet. Throws when it is no such connection, or does not say its host in the open: a server
 * with many hosts, such as a content network, would then lead to one that is not allowed.
 */
export function serverName(bytes: Buffer): string | undefined {
  let hello = Buffer.alloc(0);
  // The message can be spread over several records, each with a header of 5 bytes.
  for (let at = 0; !isWhole(hello); ) {
    if (bytes.length > at && bytes[at] !== 22) throw new Error("not a TLS connection");
    const end = at + 5 + (bytes.length < at + 5 ? 0 : bytes.readUInt16BE(at + 3));
    if (bytes.length < at + 5 || bytes.length < end) {
      if (bytes.length > HELLO_LIMIT) throw new Error("its first message is too long");
      return undefined;
    }
    hello = Buffer.concat([hello, bytes.subarray(at + 5, end)]);
    if (hello.length > 0 && hello[0] !== 1) throw new Error("not a TLS connection");
    at = end;
  }
  // Past the kind, the length, the version and the random bytes, then three lists.
  let at = 4 + 2 + 32;
  at += 1 + hello.readUInt8(at);
  at += 2 + hello.readUInt16BE(at);
  at += 1 + hello.readUInt8(at);
  const end = at + 2 + hello.readUInt16BE(at);
  const names: string[] = [];
  for (at += 2; at < end; ) {
    const kind = hello.readUInt16BE(at);
    const length = hello.readUInt16BE(at + 2);
    if (kind === 0xfe0d) throw new Error("it hides its host");
    // One name of the kind "host name", after the lengths of the list and of the name.
    if (kind === 0) names.push(hello.toString("latin1", at + 4 + 5, at + 4 + length));
    at += 4 + length;
  }
  if (names.length !== 1) throw new Error("it names no host");
  return names[0];
}

function isWhole(hello: Buffer): boolean {
  return hello.length >= 4 && hello.length >= 4 + hello.readUIntBE(1, 3);
}

type Json = Readonly<Record<string, unknown>>;

/** Pictures and documents that are in the request itself. */
const SOURCES: readonly unknown[] = ["base64", "text", "content"];
/** How a message can bring in a tool: by its name in `tools`, or with its definition. */
const ADDED: readonly unknown[] = ["tool_reference", "tool_definition"];

/**
 * Why a request may not go to Claude, or undefined when it may. Refused is what makes Claude's
 * servers reach other places, because an agent could send things there: MCP servers, a picture or
 * document by its address, and tools that run on those servers. A tool therefore has to be of the
 * kind `custom`, which runs where the agent is. Claude Code 2.1.358 sends no other kind.
 */
export function requestProblem(body: unknown): string | undefined {
  if (!isObject(body)) return "the request is not an object";
  if ("mcp_servers" in body) return "MCP servers are not allowed";
  if (body.tools !== undefined && !Array.isArray(body.tools)) return "the tools are not a list";
  for (const tool of body.tools ?? []) {
    const problem = toolProblem(tool);
    if (problem) return problem;
  }
  // Schemas, and what tools were called with, are only text to Claude's servers.
  const { tools, output_config, ...rest } = body;
  const left: unknown[] = [rest];
  while (left.length > 0) {
    const value = left.pop();
    if (Array.isArray(value)) for (const each of value) left.push(each);
    if (!isObject(value)) continue;
    if (value.type === "url") return "a source by its address is not allowed";
    if (isObject(value.source) && !SOURCES.includes(value.source.type)) {
      return `a source of the kind ${value.source.type} is not allowed`;
    }
    // A tool that is added in the middle of a conversation. A definition is looked at below. Anything
    // else has to be harmless as a tool itself.
    if (value.type === "tool_addition") {
      const { tool } = value;
      const problem = isObject(tool) && ADDED.includes(tool.type) ? undefined : toolProblem(tool);
      if (problem) return problem;
    }
    if (value.type === "tool_definition") {
      const problem = toolProblem(value.definition);
      if (problem) return problem;
      continue;
    }
    for (const [key, each] of Object.entries(value)) {
      if (key !== "input" || value.type !== "tool_use") left.push(each);
    }
  }
  return undefined;
}

function toolProblem(tool: unknown): string | undefined {
  if (!isObject(tool)) return "a tool is not an object";
  if (tool.type === undefined || tool.type === "custom") return undefined;
  return `a tool of the kind ${tool.type} is not allowed`;
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The text of a file without the line end that saving it can leave. */
export function withoutLineEnd(text: string): string {
  return text.replace(/\r?\n$/, "");
}

/** A refusal, with its HTTP status. */
class Refused extends Error {
  readonly status: number;
  constructor(status: number, reason: string) {
    super(reason);
    this.status = status;
  }
}

function log(asked: string, reason: string): void {
  // As JSON, so that nothing an agent writes can look like another line.
  console.log(`refused ${JSON.stringify(asked.slice(0, 200))}: ${JSON.stringify(reason)}`);
}

/** Passes a connection on to an allowed host. */
async function tunnel(target: string, client: Duplex, hosts: readonly string[]): Promise<void> {
  const host = target.replace(/:443$/, "");
  if (host === target || !hosts.includes(host)) throw new Refused(403, "it is not allowed");
  const found = await lookup(host, { all: true, family: 4 }).catch(() => []);
  const [first] = found;
  if (!first) throw new Refused(502, "it has no address");
  if (!found.every(({ address }) => isPublic(address))) {
    throw new Refused(403, "its address is not a public one");
  }
  // To the address that was looked at. A second lookup could give another.
  const server = await open(first.address).catch(() => {
    throw new Refused(502, "it does not answer");
  });
  client.on("close", () => server.destroy());
  try {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    const hello = await firstMessage(client);
    if (serverName(hello) !== host) throw new Error("the connection is for another host");
    server.write(hello);
  } catch (error) {
    // Too late for a status.
    log(target, (error as Error).message);
    client.destroy();
    return;
  }
  await Promise.all([pipeline(client, server), pipeline(server, client)]);
}

function open(address: string): Promise<Socket> {
  return new Promise((done, fail) => {
    const server = connect({ host: address, port: 443, timeout: 30_000 });
    server.once("timeout", () => server.destroy(new Error("it took too long")));
    server.once("error", fail);
    server.once("connect", () => {
      server.setTimeout(0);
      server.on("error", () => server.destroy());
      done(server);
    });
  });
}

/** Reads until the first message of a TLS connection is whole. */
function firstMessage(client: Duplex): Promise<Buffer> {
  return new Promise((done, fail) => {
    let bytes: Buffer = Buffer.alloc(0);
    const end = (error?: Error) => {
      clearTimeout(timer);
      client.off("data", read).off("close", closed).pause();
      if (error) fail(error);
      else done(bytes);
    };
    const closed = () => end(new Error("it was closed"));
    const read = (part: Buffer) => {
      bytes = Buffer.concat([bytes, part]);
      try {
        if (serverName(bytes) !== undefined) end();
      } catch (error) {
        end(error as Error);
      }
    };
    const timer = setTimeout(() => end(new Error("it says nothing")), 30_000);
    client.on("data", read).on("close", closed);
  });
}

/** What Claude gets to see of the request's headers. The login is not among them. */
const PASSED_ON =
  /^(accept|accept-encoding|user-agent|x-app|anthropic-.+|x-stainless-.+|x-claude-.+)$/;
/** Headers that are about one connection, and cookies. */
const KEPT_BACK = ["connection", "keep-alive", "transfer-encoding", "set-cookie"];

const pick = (headers: IncomingHttpHeaders, wanted: (name: string) => boolean) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => wanted(name)));

/** Passes a request on to Claude with the real login, and the answer back as it comes. */
async function ask(from: IncomingMessage, to: ServerResponse, token: string): Promise<void> {
  if (from.headers.host !== `${GATE}:${GATE_PORT}`)
    throw new Refused(403, "it is for another host");
  if (from.method !== "POST" || !PATHS.includes(from.url ?? "")) {
    throw new Refused(403, "only messages to Claude are allowed");
  }
  if (from.headers.authorization !== `Bearer ${MADE_UP_TOKEN}`)
    throw new Refused(401, "wrong login");
  // Written out again, so that Claude reads what was looked at here.
  const body = JSON.stringify(await readJson(from));

  const headers = {
    ...pick(from.headers, (name) => PASSED_ON.test(name)),
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  };
  const answer = await new Promise<IncomingMessage>((done, fail) => {
    const asked = request({ host: CLAUDE, method: "POST", path: from.url, headers }, done);
    asked.on("error", () => fail(new Refused(502, "Claude does not answer")));
    to.on("close", () => asked.destroy());
    asked.end(body);
  });
  to.writeHead(
    answer.statusCode ?? 502,
    pick(answer.headers, (name) => !KEPT_BACK.includes(name)),
  );
  await pipeline(answer, to);
}

async function readJson(from: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of from as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > SIZE_LIMIT) throw new Refused(413, "the request is too large");
    parts.push(part);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    throw new Refused(400, "the request is not JSON");
  }
  const problem = requestProblem(body);
  if (problem) throw new Refused(400, problem);
  return body;
}

function start(hosts: readonly string[]): void {
  for (const host of hosts) {
    const problem = hostProblem(host);
    if (problem) throw new Error(problem);
  }
  const token = withoutLineEnd(readFileSync(TOKEN_FILE, "utf8"));
  if (!/^[\x21-\x7e]+$/.test(token)) throw new Error("the Claude login is not one word");

  const server = createServer((from, to) => {
    ask(from, to, token).catch((error: Error) => {
      log(`${from.method} ${from.url}`, error.message);
      if (to.headersSent) return to.destroy();
      const status = error instanceof Refused ? error.status : 500;
      // In the form of Claude's own errors, which Claude Code shows.
      const message = `Dawnshift's gate: ${error instanceof Refused ? error.message : "it failed"}`;
      to.writeHead(status, { "content-type": "application/json", connection: "close" });
      to.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }));
    });
  });
  server.on("connect", ({ url = "" }: IncomingMessage, client: Duplex, early: Buffer) => {
    if (early.length > 0) client.unshift(early);
    client.on("error", () => client.destroy());
    tunnel(url, client, hosts).catch((error: Error) => {
      if (!(error instanceof Refused)) return client.destroy();
      log(url, error.message);
      client.end(`HTTP/1.1 ${error.status} Refused\r\nconnection: close\r\n\r\n`);
    });
  });
  // This name leads to the gate's address on the run's own network, and to no other it has.
  server.listen(GATE_PORT, GATE, () => console.log("ready"));
}

if (import.meta.main) {
  try {
    start(process.argv.slice(2));
  } catch (error) {
    // The runner reads it here, and gives it as the reason.
    console.log((error as Error).message);
    process.exitCode = 1;
  }
}
