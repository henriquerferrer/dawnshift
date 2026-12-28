import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

const Settings = z.object({
  port: z.int().min(1).max(65535).default(7788),
  /** The address the owner's devices use, such as `https://mini.example.ts.net`. */
  origin: z
    .string()
    .refine((text) => URL.canParse(text) && new URL(text).origin === text, "is not an origin")
    .optional(),
  /** The folder that the agents work in. `~/` stands for the home folder. */
  workDir: z.string().regex(/^~?\//, "is not an absolute path").optional(),
});
export type Settings = z.infer<typeof Settings>;

export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.DAWNSHIFT_DATA_DIR || join(homedir(), ".dawnshift"));
}

/** The data folder, created for its owner only if it is missing. */
export function createDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = dataDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function databasePath(dir: string): string {
  return join(dir, "dawnshift.db");
}

export function readSettings(dir: string): Settings {
  const path = join(dir, "settings.json");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return Settings.parse({});
    throw error;
  }
  try {
    return Settings.parse(JSON.parse(text));
  } catch (error) {
    throw new Error(`cannot use ${path}: ${(error as Error).message}`, { cause: error });
  }
}

/** The folder that the agents work in. It has to be apart from the data folder `dir`. */
export function workDir(dir: string): string {
  const written = readSettings(dir).workDir ?? "~/dawnshift-work";
  return written.startsWith("~/") ? join(homedir(), written.slice(2)) : resolve(written);
}
