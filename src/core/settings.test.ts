import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { claude, createDataDir, dataDir, readSettings, workDir } from "./settings.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-settings-"));
});

afterEach(() => rmSync(dir, { recursive: true }));

test("the data folder is ~/.dawnshift unless DAWNSHIFT_DATA_DIR names another", () => {
  expect(dataDir({})).toBe(join(homedir(), ".dawnshift"));
  expect(dataDir({ DAWNSHIFT_DATA_DIR: "" })).toBe(join(homedir(), ".dawnshift"));
  expect(dataDir({ DAWNSHIFT_DATA_DIR: dir })).toBe(dir);
});

test("a new data folder is for its owner only", () => {
  const folder = join(dir, "data");
  expect(createDataDir({ DAWNSHIFT_DATA_DIR: folder })).toBe(folder);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(createDataDir({ DAWNSHIFT_DATA_DIR: folder })).toBe(folder);
});

test("the port is 7788 when there is no settings file, and none is written", () => {
  expect(readSettings(dir)).toEqual({ port: 7788 });
  expect(existsSync(join(dir, "settings.json"))).toBe(false);
});

test("reads the port and the origin", () => {
  const settings = { port: 9000, origin: "https://mini.example.ts.net" };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
  expect(readSettings(dir)).toEqual(settings);
});

test.each([
  ["not JSON", "{"],
  ["a port out of range", '{"port": 70000}'],
  ["a port in quotes", '{"port": "9000"}'],
  ["an origin with a path", '{"origin": "https://mini.example/app"}'],
  ["an origin that is not a web address", '{"origin": "mini"}'],
  ["a model that is not a name", '{"model": "--opus x"}'],
  ["an effort that Claude does not know", '{"effort": "huge"}'],
  ["a work folder that depends on where the runner was started", '{"workDir": "work"}'],
])("refuses %s and names the file", (_, text) => {
  writeFileSync(join(dir, "settings.json"), text);
  expect(() => readSettings(dir)).toThrow(join(dir, "settings.json"));
});

test("agents work in ~/dawnshift-work unless the settings name another folder", () => {
  expect(workDir(dir)).toBe(join(homedir(), "dawnshift-work"));
  for (const [written, meant] of [
    ["/Volumes/Disk/work", "/Volumes/Disk/work"],
    ["~/elsewhere/../work", join(homedir(), "work")],
  ]) {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ workDir: written }));
    expect(workDir(dir)).toBe(meant);
  }
});

test("agents are Opus unless the settings name another model, with Claude's own effort", () => {
  expect(claude(dir)).toEqual({ model: "opus" });
  for (const settings of [{ model: "claude-opus-5-6[1m]" }, { model: "sonnet", effort: "low" }]) {
    writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
    expect(claude(dir)).toEqual(settings);
  }
});
