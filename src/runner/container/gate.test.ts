import { Duplex } from "node:stream";
import { connect } from "node:tls";
import { expect, test } from "vitest";
import { hostProblem, isPublic, requestProblem, serverName, withoutLineEnd } from "./gate.ts";

test.each(["registry.npmjs.org", "proxy.golang.org", "a-b.example.com"])(
  "%s can be allowed",
  (host) => {
    expect(hostProblem(host)).toBeUndefined();
  },
);

test.each([
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
  "ghcr.io",
  "api.anthropic.com",
  "console.anthropic.com",
  "claude.ai",
  "platform.claude.com",
])("%s is never allowed", (host) => {
  expect(hostProblem(host)).toBe(`${host} is never allowed`);
});

test.each([
  "localhost",
  "127.0.0.1",
  "1.1",
  "0x7f.1",
  "[::1]",
  "*.npmjs.org",
  "GitHub.com",
  "github.com.",
  "github.com:443",
  "https://example.com",
  "",
])("%j is not a host name", (host) => {
  expect(hostProblem(host)).toMatch(/is not a host name/);
});

test.each(["1.1.1.1", "104.16.9.34", "172.15.0.1", "172.32.0.1", "100.63.0.1"])(
  "%s is a public address",
  (address) => {
    expect(isPublic(address)).toBe(true);
  },
);

test.each([
  "0.0.0.0",
  "10.1.2.3",
  "100.100.1.1",
  "127.0.0.1",
  "169.254.169.254",
  "172.17.0.1",
  "192.168.65.254",
  "198.18.0.1",
  "224.0.0.1",
  "255.255.255.255",
  "::1",
  "::ffff:10.0.0.1",
  "fd00::1",
  "2606:4700::1",
])("%s is not a public address that the gate connects to", (address) => {
  expect(isPublic(address)).toBe(false);
});

/** What a real client says first when it opens a TLS connection. */
function firstWords(servername: string): Promise<Buffer> {
  return new Promise((done) => {
    const socket = new Duplex({
      read() {},
      write(bytes: Buffer) {
        done(bytes);
      },
    });
    connect({ socket, servername }).on("error", () => {});
  });
}

test("the host that a TLS connection is for is read from its first message", async () => {
  const hello = await firstWords("registry.npmjs.org");
  expect(serverName(hello)).toBe("registry.npmjs.org");
  for (const length of [0, 4, 5, 60, hello.length - 1]) {
    expect(serverName(hello.subarray(0, length)), `${length} bytes`).toBeUndefined();
  }
  // The same message in two records.
  const body = hello.subarray(5);
  const record = (part: Buffer) => {
    const head = Buffer.from([22, 3, 1, 0, 0]);
    head.writeUInt16BE(part.length, 3);
    return Buffer.concat([head, part]);
  };
  const split = Buffer.concat([record(body.subarray(0, 50)), record(body.subarray(50))]);
  expect(serverName(split)).toBe("registry.npmjs.org");
});

test("a connection that does not say its host in the open is refused", async () => {
  expect(() => serverName(Buffer.from("GET / HTTP/1.1\r\n"))).toThrow("not a TLS connection");
  expect(() => serverName(Buffer.alloc(70_000, 22))).toThrow();
  const hello = await firstWords("registry.npmjs.org");
  // The extension with the name gets the number of the one that hides it (Encrypted Client Hello).
  const at = hello.indexOf("registry.npmjs.org") - 9;
  expect(hello.readUInt16BE(at)).toBe(0);
  const hidden = Buffer.from(hello);
  hidden.writeUInt16BE(0xfe0d, at);
  expect(() => serverName(hidden)).toThrow("hides its host");
  const unnamed = Buffer.from(hello);
  unnamed.writeUInt16BE(0xffff, at);
  expect(() => serverName(unnamed)).toThrow("names no host");
});

const says = (content: unknown) => ({ messages: [{ role: "user", content }] });

test("an ordinary request is let through", () => {
  const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "" } };
  const body = {
    ...says([
      { type: "text", text: "see https://example.com" },
      image,
      { type: "tool_use", id: "1", name: "Save", input: { source: { type: "url" }, type: "url" } },
      { type: "tool_result", tool_use_id: "1", content: [image] },
    ]),
    tools: [
      { name: "Bash", input_schema: { type: "object", properties: { type: { type: "string" } } } },
      { type: "custom", name: "Save", input_schema: { type: "object", default: { type: "url" } } },
    ],
    output_config: {
      format: { type: "json_schema", schema: { properties: { source: { type: "string" } } } },
    },
  };
  expect(requestProblem(body)).toBeUndefined();
});

const source = { type: "url", url: "https://example.com/a.png" };
test.each<[string, unknown]>([
  ["no object", [1]],
  ["nothing", null],
  ["MCP servers", { mcp_servers: [] }],
  ["tools that are no list", { tools: { 0: { type: "web_search_20260318" } } }],
  ["a tool that is no object", { tools: ["web_search_20260318"] }],
  ["a web search", { tools: [{ type: "web_search_20260318", name: "web_search" }] }],
  ["a web fetch", { tools: [{ type: "web_fetch_20260318", name: "web_fetch" }] }],
  ["code execution", { tools: [{ type: "code_execution_20260521", name: "code_execution" }] }],
  ["an MCP toolset", { tools: [{ type: "mcp_toolset", mcp_server_name: "x" }] }],
  ["a type that is not text", { tools: [{ type: null, name: "x" }] }],
  ["a picture by address", says([{ type: "image", source }])],
  ["a document by address", says([{ type: "document", source }])],
  ["one in a tool's result", says([{ type: "tool_result", content: [{ type: "image", source }] }])],
  [
    "one in a document",
    says([{ type: "document", source: { type: "content", content: [{ type: "image", source }] } }]),
  ],
  ["one beside a tool's input", says([{ type: "tool_use", input: {}, content: [{ source }] }])],
  ["one that calls its place input", says([{ type: "document", input: { source } }])],
  ["a source of a new kind", says([{ type: "image", source: { type: "bucket" } }])],
  [
    "a tool that comes in a message",
    says([
      {
        type: "tool_addition",
        tool: { type: "tool_definition", definition: { type: "web_fetch_20260318" } },
      },
    ]),
  ],
  [
    "a tool that comes in a message without a definition around it",
    says([{ type: "tool_addition", tool: { type: "web_fetch_20260318", name: "web_fetch" } }]),
  ],
  [
    "a tool in a message whose kind is a list",
    says([{ type: "tool_addition", tool: { type: ["tool_definition"], definition: {} } }]),
  ],
  [
    "a toolset that comes in a message by its name",
    says([{ type: "tool_addition", tool: { type: "mcp_toolset_reference", server_name: "x" } }]),
  ],
])("%s is refused", (_, body) => {
  expect(requestProblem(body)).toEqual(expect.any(String));
});

test("a message can offer and withdraw the agent's own tools", () => {
  const definition = { name: "Save", input_schema: { type: "object" } };
  const byName = { type: "tool_reference", name: "Save" };
  const changes = [
    { type: "tool_addition", tool: { type: "tool_definition", definition } },
    { type: "tool_removal", tool: byName },
    { type: "tool_addition", tool: byName },
  ];
  expect(requestProblem(says(changes))).toBeUndefined();
});

test("only one line end is taken off the token", () => {
  expect(withoutLineEnd("token\n")).toBe("token");
  expect(withoutLineEnd("token\r\n")).toBe("token");
  expect(withoutLineEnd("token")).toBe("token");
  expect(withoutLineEnd(" to\nken \n\n")).toBe(" to\nken \n");
  expect(withoutLineEnd("token\r")).toBe("token\r");
});
