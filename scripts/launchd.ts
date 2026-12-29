// What leads this Mac to a copy of Dawnshift: the two services that launchd keeps running for the
// logged-in user, and the `dawnshift` command. An update calls `services` and `command` of the version
// that it installs, so their names, what they take and
// the paths that they return have to stay.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { logPath } from "../src/core/settings.ts";
import { PROGRAM_PATH } from "../src/runner/projects/checkout.ts";
import { look, quoted, shown } from "./shell.ts";

export type Service = {
  label: string;
  /** Where launchd looks for its file at each login. */
  path: string;
  /** What that file holds. */
  file: string;
};

/**
 * The app and the runner, each a service of its own, so that one can be restarted without the other.
 * `node` is the program that runs them, `root` this copy of Dawnshift, and `dir` the data folder.
 */
export function services(node: string, root: string, dir: string): Service[] {
  return (
    [
      ["app", "scripts/start-app.ts"],
      ["runner", "src/runner/main.ts"],
    ] as const
  ).map(([name, program]) => {
    const label = `dawnshift.${name}`;
    const file = plist({
      Label: label,
      ProgramArguments: [node, join(root, program)],
      WorkingDirectory: root,
      // launchd gives a program none of what a terminal sets.
      EnvironmentVariables: {
        PATH: PROGRAM_PATH,
        DAWNSHIFT_DATA_DIR: dir,
        NODE_ENV: "production",
      },
      RunAtLoad: true,
      // Starts it again however it ended.
      KeepAlive: true,
      StandardOutPath: logPath(dir, name),
      StandardErrorPath: logPath(dir, name),
    });
    return { label, path: join(homedir(), "Library/LaunchAgents", `${label}.plist`), file };
  });
}

/** What tells the command's file from one that somebody else wrote. */
const MARK = "# Written by Dawnshift's install-service.";

/** The `dawnshift` command: where it is, and its text. */
export function command(node: string, root: string, dir: string): Omit<Service, "label"> {
  const file = `#!/bin/sh
${MARK}
[ -n "$DAWNSHIFT_DATA_DIR" ] || DAWNSHIFT_DATA_DIR=${quoted(dir)}
export DAWNSHIFT_DATA_DIR
exec ${quoted(node)} ${quoted(join(root, "src/cli/main.ts"))} "$@"
`;
  return { path: join(homedir(), ".local/bin/dawnshift"), file };
}

/** Throws when the owner has another file where the command `path` belongs. */
export function refuseOtherCommand(path: string): void {
  if (existsSync(path) && !readFileSync(path, "utf8").includes(MARK)) {
    throw new Error(`${path} is there already, and not Dawnshift's. Move it away first.`);
  }
}

/** The copy of Dawnshift and the data folder that the services have now, if they are installed. */
export function installed(): { root: string; dir: string } | undefined {
  const path = join(homedir(), "Library/LaunchAgents/dawnshift.runner.plist");
  if (!existsSync(path)) return undefined;
  const text = readFileSync(path, "utf8");
  const value = (key: string) => {
    const found = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(text)?.[1];
    if (found === undefined) throw new Error(`${path} does not say its ${key}.`);
    return found.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  };
  return { root: value("WorkingDirectory"), dir: value("DAWNSHIFT_DATA_DIR") };
}

const DOMAIN = `gui/${process.getuid?.()}`;

/** Services belong to a login at the Mac's own screen. */
export function checkLogin(): void {
  if (look("launchctl", "print", DOMAIN) === undefined) {
    throw new Error(
      "The services need you to be logged in at this Mac's own screen, not over ssh.",
    );
  }
}

/** What launchctl ends with when there is no such service. */
const NOT_THERE = 113;

/** Runs launchctl out of reach of a Ctrl-C in this terminal, which is not to stop it half way. */
function launchctl(...args: string[]): { status: number | null; said: string } {
  const how = { encoding: "utf8", detached: true } as const;
  const { status, stdout, stderr, error } = spawnSync("launchctl", args, how);
  if (error) throw error;
  return { status, said: `${stdout}${stderr}`.trim() };
}

function isThere(label: string): boolean {
  const { status, said } = launchctl("print", `${DOMAIN}/${label}`);
  if (status !== 0 && status !== NOT_THERE) {
    throw new Error(`launchctl does not say whether ${label} is there: ${said}`);
  }
  return status === 0;
}

/** Takes a service away, if it is there, and waits until it is gone. */
export async function stop(label: string): Promise<void> {
  if (!isThere(label)) return;
  launchctl("bootout", `${DOMAIN}/${label}`);
  for (const end = Date.now() + 60_000; isThere(label); ) {
    if (Date.now() > end) throw new Error(`${label} does not stop.`);
    await pause(200);
  }
}

/** The commands that start a service. Somebody may have turned it off, and then it does not start. */
export function startCommands({ label, path }: Pick<Service, "label" | "path">) {
  return [
    ["launchctl", "enable", `${DOMAIN}/${label}`],
    ["launchctl", "bootstrap", DOMAIN, path],
  ] as [string, ...string[]][];
}

/** Starts a service, unless it is there. */
export function start(service: Pick<Service, "label" | "path">): void {
  if (isThere(service.label)) return;
  for (const [program, ...args] of startCommands(service)) {
    console.log(shown(program, ...args));
    const { status, said } = launchctl(...args);
    if (status !== 0) throw new Error(`launchctl did not work: ${said}`);
  }
}

type Value = string | true | string[] | { [key: string]: Value };

function plist(value: Value): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${xml(value, "")}
</plist>
`;
}

function xml(value: Value, indent: string): string {
  const inner = `${indent}  `;
  if (value === true) return `${indent}<true/>`;
  if (typeof value === "string") return `${indent}<string>${escaped(value)}</string>`;
  if (Array.isArray(value)) {
    return [`${indent}<array>`, ...value.map((one) => xml(one, inner)), `${indent}</array>`].join(
      "\n",
    );
  }
  const entries = Object.entries(value).flatMap(([key, one]) => [
    `${inner}<key>${escaped(key)}</key>`,
    xml(one, inner),
  ]);
  return [`${indent}<dict>`, ...entries, `${indent}</dict>`].join("\n");
}

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
