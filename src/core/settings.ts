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
  /** The Claude model that agents use: a short name such as `opus`, or a full one. */
  model: z
    .string()
    .regex(/^[a-z0-9][\w.[\]-]*$/, "is not the name of a model")
    .optional(),
  /** How hard it thinks. Without it, that is up to Claude Code. */
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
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

/** What each of the two programs prints when it runs as a service. */
export function logPath(dir: string, program: "app" | "runner"): string {
  return join(dir, "logs", `${program}.log`);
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

/** The model that agents use, and how hard it thinks when the settings say so. */
export function claude(dir: string): {
  model: string;
  effort?: NonNullable<Settings["effort"]>;
} {
  const { model = "opus", effort } = readSettings(dir);
  return { model, ...(effort && { effort }) };
}
