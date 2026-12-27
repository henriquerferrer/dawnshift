import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** The package version and the commit of this checkout. The build puts the same text in the app. */
export function version(): string {
  const root = new URL("../../", import.meta.url);
  const { version } = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
  const commit = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
  return `${version}+${commit.trim()}`;
}
