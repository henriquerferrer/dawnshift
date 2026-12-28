// Stands in for Claude's servers, in a container that docker.test.ts starts. It prints each request
// on a line, and answers "pong" in two parts with a second between them.
import { readFileSync } from "node:fs";
import { createServer } from "node:https";

const options = { key: readFileSync("/tls/key.pem"), cert: readFileSync("/tls/cert.pem") };
createServer(options, async (request, response) => {
  let body = "";
  for await (const part of request.setEncoding("utf8")) body += part;
  const { method, url, headers } = request;
  console.log(JSON.stringify({ method, url, headers, body: JSON.parse(body) }));
  response.writeHead(200, { "content-type": "text/event-stream", "x-stand-in": "yes" });
  const send = (type: string, data: object) =>
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const usage = { input_tokens: 1, output_tokens: 1 };
  const message = { id: "msg_1", type: "message", role: "assistant", content: [], usage };
  send("message_start", { message: { ...message, model: "claude-opus-5-6", stop_reason: null } });
  await new Promise((done) => setTimeout(done, 1000));
  send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "pong" } });
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: "end_turn" }, usage });
  send("message_stop", {});
  response.end();
}).listen(443, () => console.log("ready"));
