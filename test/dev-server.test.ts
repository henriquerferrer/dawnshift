import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { freePort } from "../e2e/app.ts";

test("the dev server takes its port from the settings when it inherits PORT", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "dawnshift-dev-"));
  const port = await freePort();
  const otherPort = await freePort();
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ port }));
  const dev = spawn(resolve("node_modules/.bin/vite"), ["dev"], {
    env: {
      ...process.env,
      NODE_ENV: "development",
      DAWNSHIFT_DATA_DIR: dataDir,
      PORT: String(otherPort),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(dev, "exit");
  let output = "";
  for (const stream of [dev.stdout, dev.stderr]) {
    stream.on("data", (chunk) => {
      output += chunk;
    });
  }
  try {
    await expect.poll(() => output, { timeout: 30_000 }).toMatch(/http:\/\/\S+:\d+\//);
    expect(output).toContain(`http://127.0.0.1:${port}/`);
  } finally {
    dev.kill();
    await exited;
    rmSync(dataDir, { recursive: true });
  }
}, 60_000);
