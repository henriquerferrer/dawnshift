import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { MIGRATIONS } from "./migrations/index.ts";
import { type Db, modeOf, openDb, schemaVersion, write } from "./open.ts";

let dir: string;
let path: string;
const opened: Db[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dawnshift-db-"));
  path = join(dir, "dawnshift.db");
});

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
  rmSync(dir, { recursive: true });
});

function open(...args: Parameters<typeof openDb>): Db {
  const db = openDb(...args);
  opened.push(db);
  return db;
}

function contents(db: Db): unknown {
  return {
    version: schemaVersion(db),
    schema: db.prepare("SELECT name, sql FROM sqlite_master ORDER BY name").all(),
    meta: db.prepare("SELECT * FROM meta").all(),
  };
}

const addNotes = (db: Db) => {
  db.exec("CREATE TABLE notes (body TEXT NOT NULL)");
};

test("creates the schema in an empty folder, in WAL", () => {
  const db = open(path, "normal");
  expect(contents(db)).toEqual({
    version: MIGRATIONS.length,
    schema: expect.arrayContaining([expect.objectContaining({ name: "meta" })]),
    meta: [{ key: "mode", value: "normal" }],
  });
  expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
});

test("a second open changes nothing", () => {
  const first = open(path, "normal");
  const before = contents(first);
  const dataVersion = first.pragma("data_version", { simple: true });
  const second = open(path, "normal");
  expect(contents(second)).toEqual(before);
  expect(first.pragma("data_version", { simple: true })).toBe(dataVersion);
});

test("applies only the migrations that are missing", () => {
  open(path, "normal").close();
  const db = open(path, "normal", [...MIGRATIONS, addNotes]);
  expect(schemaVersion(db)).toBe(MIGRATIONS.length + 1);
  expect(db.prepare("SELECT * FROM notes").all()).toEqual([]);
});

test("holds the write lock before the first migration changes anything", () => {
  const other = open(path, "normal");
  other.pragma("busy_timeout = 0");
  const migration = () => expect(() => write(other, () => {})).toThrow(/locked/);
  open(path, "normal", [...MIGRATIONS, migration]);
  expect.assertions(1);
});

test("a migration that throws leaves the previous schema and rows intact", () => {
  const db = open(path, "normal", [...MIGRATIONS, addNotes]);
  write(db, () => db.prepare("INSERT INTO notes VALUES ('kept')").run());
  const before = contents(db);

  const broken = (db: Db) => {
    db.exec("CREATE TABLE extra (id INTEGER)");
    db.exec("DELETE FROM notes");
    throw new Error("half way");
  };
  expect(() => openDb(path, "normal", [...MIGRATIONS, addNotes, addNotes, broken])).toThrow();
  expect(() => openDb(path, "normal", [...MIGRATIONS, addNotes, broken])).toThrow("half way");

  expect(contents(db)).toEqual(before);
  expect(db.prepare("SELECT * FROM notes").all()).toEqual([{ body: "kept" }]);
});

test("a first migration that throws leaves a file that opens as new", () => {
  const broken = () => {
    throw new Error("half way");
  };
  expect(() => openDb(path, "demo", [...MIGRATIONS, broken])).toThrow("half way");
  expect(contents(open(path, "normal"))).toMatchObject({
    meta: [{ key: "mode", value: "normal" }],
  });
});

test("refuses a database newer than the code", () => {
  const db = open(path, "normal", [...MIGRATIONS, addNotes]);
  const before = contents(db);
  expect(() => openDb(path, "normal")).toThrow(/newer/);
  expect(contents(db)).toEqual(before);
});

test.each([
  ["normal", "demo"],
  ["demo", "normal"],
] as const)("a %s database is refused in %s mode, and not migrated", (saved, other) => {
  const db = open(path, saved);
  const before = contents(db);
  expect(() => openDb(path, other, [...MIGRATIONS, addNotes])).toThrow(`${saved} mode`);
  expect(contents(db)).toEqual(before);
});

test("write commits what it did and returns the result", () => {
  const db = open(path, "normal", [...MIGRATIONS, addNotes]);
  expect(write(db, () => db.prepare("INSERT INTO notes VALUES ('a')").run().changes)).toBe(1);
  expect(
    open(path, "normal", [...MIGRATIONS, addNotes])
      .prepare("SELECT * FROM notes")
      .all(),
  ).toEqual([{ body: "a" }]);
});

test("write undoes everything when it throws, inner writes included", () => {
  const db = open(path, "normal", [...MIGRATIONS, addNotes]);
  const insert = db.prepare("INSERT INTO notes VALUES (?)");
  expect(() =>
    write(db, () => {
      insert.run("outer");
      write(db, () => insert.run("inner"));
      insert.run("after the inner one");
      throw new Error("no");
    }),
  ).toThrow("no");
  expect(db.prepare("SELECT * FROM notes").all()).toEqual([]);
});

test("a change outside write is refused, before and after a write", () => {
  const db = open(path, "normal", [...MIGRATIONS, addNotes]);
  const insert = db.prepare("INSERT INTO notes VALUES ('x')");
  expect(() => insert.run()).toThrow(/readonly/);
  write(db, () => insert.run());
  expect(() => insert.run()).toThrow(/readonly/);
  expect(() => db.transaction(() => insert.run()).immediate()).toThrow(/readonly/);
});

test("write holds the lock from its start, so nobody writes between its read and its write", () => {
  const db = open(path, "normal", [...MIGRATIONS, addNotes]);
  const other = open(path, "normal", [...MIGRATIONS, addNotes]);
  other.pragma("busy_timeout = 0");
  write(db, () => {
    db.prepare("SELECT * FROM notes").all();
    expect(() => write(other, () => {})).toThrow(/locked/);
    db.prepare("INSERT INTO notes VALUES ('mine')").run();
  });
  expect(db.prepare("SELECT * FROM notes").all()).toEqual([{ body: "mine" }]);
});

test.each(["normal", "demo"] as const)(
  "in any mode it opens a %s database, which stays so",
  (mode) => {
    open(path, mode);
    expect(modeOf(open(path, "any"))).toBe(mode);
    expect(() => openDb(path, mode === "demo" ? "normal" : "demo")).toThrow(
      `was created in ${mode} mode`,
    );
  },
);

test("a new database that is opened in any mode is a normal one", () => {
  expect(modeOf(open(path, "any"))).toBe("normal");
  expect(() => openDb(path, "demo")).toThrow("was created in normal mode");
});
