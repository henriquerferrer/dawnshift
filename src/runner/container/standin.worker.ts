// Stands in for Claude's servers, in a container that fixture.ts starts. It prints each request on a
// line, and answers "pong" in two parts with a second between them. When it is given turns, as JSON
// in its first argument, it plays those first, one for each request that an agent sends. The models
// "used-up" and "refused" get no answer: the plan is used up, or the login is wrong.
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { createServer } from "node:https";

export type Turn =
  /** The agent uses a tool. */
  | { tool: string; input: unknown; id?: string }
  /** The plan is used up, until this time in seconds. `credits`: and so is what was bought on top. */
  | { limitUntil: number; credits?: true }
  /** No answer comes. */
  | { silence: true };

const turns = JSON.parse(process.argv[2] ?? "[]") as Turn[];
let calls = 0;

const options = { key: readFileSync("/tls/key.pem"), cert: readFileSync("/tls/cert.pem") };
createServer(options, async (request, response) => {
  let text = "";
  for await (const part of request.setEncoding("utf8")) text += part;
  const { method, url, headers } = request;
  const body = JSON.parse(text);
  console.log(JSON.stringify({ method, url, headers, body }));
  if (body.model === "used-up")
    return refuse(response, { limitUntil: Math.floor(Date.now() / 1000) + 3600 });
  if (body.model === "refused") {
    const error = { type: "authentication_error", message: "Invalid bearer token" };
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ type: "error", error }));
    return;
  }
  const turn = body.tools?.length > 0 ? turns.shift() : undefined;
  if (turn && "silence" in turn) return;
  if (turn && "limitUntil" in turn) return refuse(response, turn);

  response.writeHead(200, { "content-type": "text/event-stream", "x-stand-in": "yes" });
  const send = (type: string, data: object) =>
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const usage = { input_tokens: 1, output_tokens: 1 };
  const message = { id: `msg_${++calls}`, type: "message", role: "assistant", content: [], usage };
  send("message_start", { message: { ...message, model: "claude-opus-5-6", stop_reason: null } });
  if (turn) {
    const { tool: name, input, id = `toolu_${calls}` } = turn;
    send("content_block_start", {
      index: 0,
      content_block: { type: "tool_use", id, name, input: {} },
    });
    const partial_json = JSON.stringify(input);
    send("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json } });
  } else {
    await new Promise((done) => setTimeout(done, 1000));
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "pong" } });
  }
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: turn ? "tool_use" : "end_turn" }, usage });
  send("message_stop", {});
  response.end();
}).listen(443, () => console.log("ready"));

/** As Claude does it for a plan, whose limits it names in headers. */
function refuse(
  response: ServerResponse,
  { limitUntil, credits }: { limitUntil: number; credits?: true },
): void {
  response.writeHead(429, {
    "content-type": "application/json",
    "anthropic-ratelimit-unified-status": "rejected",
    "anthropic-ratelimit-unified-representative-claim": credits ? "overage" : "five_hour",
    "anthropic-ratelimit-unified-reset": `${limitUntil}`,
    ...(credits && {
      "anthropic-ratelimit-unified-overage-status": "rejected",
      "anthropic-ratelimit-unified-overage-disabled-reason": "out_of_credits",
    }),
  });
  const error = { type: "rate_limit_error", message: "This request would exceed your limit" };
  response.end(JSON.stringify({ type: "error", error }));
}
