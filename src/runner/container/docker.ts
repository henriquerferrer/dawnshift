// Runs the `docker` program, and builds the image that containers are made from.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const DOCKERFILE = fileURLToPath(new URL("../../../agents/Dockerfile", import.meta.url));

/** The image. Its tag changes with the Dockerfile and the two programs that are copied in. */
export const IMAGE = `dawnshift-agent:${contents()}`;

function contents(): string {
  const hash = createHash("sha256");
  for (const file of [DOCKERFILE, `${HERE}gate.ts`, `${HERE}probe.ts`]) {
    hash.update(readFileSync(file)).update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

/** What `docker` gets to know of the runner's environment: how to find its server. */
export function dockerEnv(): Record<string, string> {
  const home = homedir();
  const env: Record<string, string> = {
    HOME: home,
    PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${home}/.docker/bin`,
  };
  for (const name of ["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  return env;
}

/** Runs `docker` and returns what it prints. Rejects with the reason that it gives. */
export function docker(...args: string[]): Promise<string> {
  return run(args, 60_000);
}

/** Builds the image, unless it is there. */
export async function buildImage(): Promise<void> {
  if (await docker("image", "ls", "--quiet", IMAGE)) return;
  await run(["build", "--tag", IMAGE, "--file", DOCKERFILE, HERE], 30 * 60_000);
}

function run(args: string[], timeout: number): Promise<string> {
  const options = { env: dockerEnv(), timeout, maxBuffer: 64 * 1024 * 1024 };
  return new Promise((done, fail) => {
    execFile("docker", args, options, (error, stdout, stderr) => {
      if (!error) return done(stdout.trim());
      fail(new Error(reasonOf(args, error, stderr.trim()), { cause: error }));
    });
  });
}

function reasonOf(args: string[], error: Error & { code?: unknown }, said: string): string {
  if (error.code === "ENOENT") return "Docker is not installed";
  // Older and newer versions word it differently.
  if (/cannot connect to the docker daemon|failed to connect to the docker api/i.test(said)) {
    return "Docker is not running";
  }
  return `docker ${args[0]}: ${said.slice(-2000) || error.message}`;
}

if (import.meta.main) {
  await buildImage();
  console.log(IMAGE);
}
