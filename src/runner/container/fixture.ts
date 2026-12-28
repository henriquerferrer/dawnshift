// A gate with a stand-in for Claude's servers behind it, for the tests with real containers.
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect } from "vitest";
import type { WorkFixture } from "../workspace/fixture.ts";
import type { Owner } from "../workspace/folders.ts";
import { namesOf, openGate, user } from "./container.ts";
import { docker, IMAGE } from "./docker.ts";
import type { Turn } from "./standin.worker.ts";

/** A request, as the stand-in got it. */
export type Seen = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
};

export type StandIn = {
  requests: () => Promise<Seen[]>;
  /** Opens the gate that leads to the stand-in, if it is not open. */
  open: () => Promise<void>;
  remove: () => Promise<unknown>;
};

/** `also` are other names that lead to it, and `turns` what it answers before it says "pong". */
export async function withStandIn(
  fixture: WorkFixture,
  run: Owner,
  { also = [], turns = [] }: { also?: string[]; turns?: Turn[] } = {},
): Promise<StandIn> {
  const { gate, out } = namesOf(run);
  const tls = join(fixture.root, "tls");
  const name = `${gate}-stand-in`;
  if (!existsSync(tls)) {
    mkdirSync(tls);
    await docker(
      ...["run", "--rm", "--user", user(), "--volume", `${tls}:/tls`, IMAGE],
      ...["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"],
      ...["-subj", "/CN=api.anthropic.com", "-addext", "subjectAltName=DNS:api.anthropic.com"],
      ...["-keyout", "/tls/key.pem", "-out", "/tls/cert.pem"],
    );
  }
  const open = () =>
    openGate(fixture.dir, run, (args) => [
      args[0] as string,
      ...["--volume", `${tls}:/tls:ro`, "--env", "NODE_EXTRA_CA_CERTS=/tls/cert.pem"],
      ...args.slice(1),
    ]);
  await open();
  const program = resolve("src/runner/container/standin.worker.ts");
  await docker(
    ...["run", "--detach", "--name", name, "--network", out],
    ...["api.anthropic.com", ...also].flatMap((alias) => ["--network-alias", alias]),
    ...["--volume", `${tls}:/tls:ro`],
    ...["--volume", `${program}:/standin.ts:ro`, IMAGE],
    ...["node", "/standin.ts", JSON.stringify(turns)],
  );
  const lines = async () => (await docker("logs", name)).split("\n").filter(Boolean);
  await expect.poll(lines, { timeout: 20_000 }).toContain("ready");
  return {
    requests: async () => (await lines()).slice(1).map((line) => JSON.parse(line) as Seen),
    open,
    remove: () => docker("rm", "--force", "--volumes", name),
  };
}
