// What the installer and the update do with programs and files.
import { spawnSync } from "node:child_process";
import { renameSync, rmSync, writeFileSync } from "node:fs";

/** A command as somebody would type it. */
export function shown(program: string, ...args: string[]): string {
  const words = [program, ...args].map((word) =>
    /^[\w./:=@-]+$/.test(word) ? word : quoted(word),
  );
  return `$ ${words.join(" ")}`;
}

/** Shows a command, and runs it in this terminal. */
export function run(cwd: string, program: string, ...args: string[]): void {
  console.log(shown(program, ...args));
  const { status, error } = spawnSync(program, args, { cwd, stdio: "inherit" });
  if (error) throw error;
  if (status !== 0) throw new Error(`${program} did not work, so nothing after it was done.`);
}

/** Runs a command that only looks. Returns what it prints, or undefined when it fails. */
export function look(program: string, ...args: string[]): string | undefined {
  const { status, stdout } = spawnSync(program, args, { encoding: "utf8" });
  return status === 0 ? stdout : undefined;
}

export const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/** Writes a file in one step, so that nobody reads half of it, also after a power cut. */
export function save(path: string, text: string, mode: number): void {
  const draft = `${path}.new`;
  rmSync(draft, { force: true });
  writeFileSync(draft, text, { mode, flush: true });
  renameSync(draft, path);
}
