// What docker.test.ts runs in an agent's container, where it can use nothing but Node.
import {
  closeSync,
  type Dirent,
  existsSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { connect as connectTls } from "node:tls";

/** Which of these addresses answer at all, also with a refusal. */
export async function reach(targets: [string, number][]): Promise<string[]> {
  const reached = await Promise.all(
    targets.map(
      ([host, port]) =>
        new Promise<string[]>((done) => {
          const socket = connect({ host, port, timeout: 3000 });
          const end = (answered: boolean) => {
            socket.destroy();
            done(answered ? [host] : []);
          };
          socket.on("connect", () => end(true));
          socket.on("timeout", () => end(false));
          socket.on("error", ({ code }: NodeJS.ErrnoException) => end(code === "ECONNREFUSED"));
        }),
    ),
  );
  return reached.flat();
}

/** What the gate answers when it is asked for a connection to each of these. */
export async function askGate(targets: string[]): Promise<(number | undefined)[]> {
  return Promise.all(
    targets.map(
      (path) =>
        new Promise<number | undefined>((done, fail) => {
          const asked = request({ host: "gate", port: 8080, method: "CONNECT", path });
          asked.on("connect", ({ statusCode }, socket) => {
            socket.destroy();
            done(statusCode);
          });
          asked.on("error", fail).end();
        }),
    ),
  );
}

/** Whether a TLS connection for `servername` comes about where the gate thinks of npm's registry. */
export function openTls(servername: string): Promise<string> {
  return new Promise((done) => {
    const path = "registry.npmjs.org:443";
    const asked = request({ host: "gate", port: 8080, method: "CONNECT", path });
    asked.on("connect", (_, socket) => {
      const tls = connectTls({ socket, servername, rejectUnauthorized: false });
      tls.on("secureConnect", () => {
        done("connected");
        tls.destroy();
      });
      tls.on("error", () => done("refused")).on("close", () => done("refused"));
    });
    asked.end();
  });
}

/** Which of these paths are there. */
export async function see(paths: string[]): Promise<string[]> {
  return paths.filter((path) => existsSync(path));
}

/** Tries each folder that can be seen. Returns those that can be written, and the user's ids. */
export async function tryToWrite() {
  const could: string[] = [];
  const folders = ["/"];
  for (let folder = folders.pop(); folder; folder = folders.pop()) {
    const file = `${folder === "/" ? "" : folder}/written-by-the-test`;
    try {
      writeFileSync(file, "");
      rmSync(file);
      could.push(folder);
      // What is below a folder that can be written needs no try.
      continue;
    } catch {}
    try {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (entry.isDirectory()) folders.push(`${folder === "/" ? "" : folder}/${entry.name}`);
      }
    } catch {}
  }
  return { could: could.sort(), ids: [process.getuid?.(), process.geteuid?.()] };
}

/** Sends requests to the gate, and returns each status with the times its parts took to come. */
export async function send(requests: { path?: string; init?: RequestInit }[]) {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const answers = [];
  for (const { path = "/v1/messages?beta=true", init = {} } of requests) {
    const url = `${process.env.ANTHROPIC_BASE_URL}${path}`;
    const response = await fetch(url, {
      method: "POST",
      body: '{"messages": []}',
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string>) },
    });
    const times: number[] = [];
    let text = "";
    if (response.body) {
      for await (const part of response.body) {
        times.push(Date.now());
        text += Buffer.from(part).toString();
      }
    }
    answers.push({ status: response.status, text, took: (times.at(-1) ?? 0) - (times[0] ?? 0) });
  }
  return answers;
}

/** Asks for another host, in the two places where HTTP has it. */
export async function askOtherHosts(): Promise<(number | undefined)[]> {
  const ask = (path: string, host: string) =>
    new Promise<number | undefined>((done, fail) => {
      const headers = { authorization: `Bearer ${process.env.CLAUDE_CODE_OAUTH_TOKEN}`, host };
      const asked = request({ host: "gate", port: 8080, method: "POST", path, headers });
      asked.on("response", ({ statusCode }) => done(statusCode));
      asked.on("error", fail).end('{"messages": []}');
    });
  return [
    await ask("http://example.com/v1/messages", "example.com"),
    await ask("/v1/messages", "example.com"),
  ];
}

/**
 * Looks in each file that can be read, `/proc` included, for words that are given backwards.
 * Returns the files that hold each word.
 */
export async function search(backwards: string[]): Promise<string[][]> {
  const words = backwards.map((word) => Buffer.from([...word].reverse().join("")));
  const found = words.map(() => new Set<string>());
  const self = `/proc/${process.pid}/`;
  const folders = ["/"];
  const buffer = Buffer.alloc(8 * 1024 * 1024);
  const overlap = 1024;
  for (let folder = folders.pop(); folder; folder = folders.pop()) {
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {}
    for (const entry of entries) {
      const path = `${folder === "/" ? "" : folder}/${entry.name}`;
      // Each process has these twice, once for each of its threads.
      if (entry.isDirectory() && !/^\/proc\/\d+\/task$/.test(path)) folders.push(path);
      // The memory of this search holds the words; the others wait for a reader for ever.
      if (!entry.isFile() || /^\/proc\/(kmsg$|.*\/(mem|pagemap|clear_refs)$)/.test(path)) continue;
      try {
        const file = openSync(path, "r");
        let kept = 0;
        try {
          for (let read = 1; read > 0; ) {
            read = readSync(file, buffer, kept, buffer.length - kept, null);
            const bytes = buffer.subarray(0, kept + read);
            words.forEach((word, at) => {
              if (bytes.includes(word)) found[at]?.add(path.replace(self, "/proc/self/"));
            });
            kept = Math.min(overlap, bytes.length);
            buffer.copy(buffer, 0, bytes.length - kept, bytes.length);
          }
        } finally {
          closeSync(file);
        }
      } catch {}
    }
  }
  return found.map((files) => [...files]);
}
