import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { build, copyProject } from "./build.ts";

let copy: string;

beforeEach(() => {
  copy = copyProject();
});

afterEach(() => rmSync(copy, { recursive: true }));

test("a build in which a page component imports the database fails", () => {
  writeFileSync(
    join(copy, "src/routes/index.tsx"),
    `import { createFileRoute } from "@tanstack/react-router";
import { openDb } from "../core/db/open.ts";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  return <button type="button" onClick={() => openDb("x", "normal")}>Dawnshift</button>;
}
`,
  );
  const { status, output } = build(copy);
  expect(output).toMatch(
    /Import denied in client environment[\s\S]*src\/core\/db\/[\s\S]*Importer: src\/routes\/index\.tsx/,
  );
  expect(status).not.toBe(0);
}, 120_000);
