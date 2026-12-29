// The two services that launchd keeps running for the logged-in user.
import { homedir } from "node:os";
import { join } from "node:path";
import { logPath } from "../src/core/settings.ts";
import { PROGRAM_PATH } from "../src/runner/projects/checkout.ts";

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
