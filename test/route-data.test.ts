import { createRootRoute, createRoute, type StaticDataRouteOption } from "@tanstack/react-router";
import { expect, test } from "vitest";
import { pagesOf } from "../src/app/route-data.ts";

const good: StaticDataRouteOption = {
  kind: "page",
  title: "Runs",
  nav: "runs",
  states: ["empty"],
};

/** A tree with one route, which has the given data. */
function tree(path: string, staticData: StaticDataRouteOption | undefined) {
  const root = createRootRoute({ staticData: { kind: "page", title: "Page not found" } });
  const options = { getParentRoute: () => root, path, staticData };
  // The type check refuses a route like the broken ones here, so it is told otherwise.
  return root.addChildren([createRoute(options as typeof options & { staticData: typeof good })]);
}

test("gives each page its address and data, and leaves out server routes", () => {
  const root = createRootRoute({ staticData: { kind: "page", title: "Page not found" } });
  const at = { getParentRoute: () => root };
  const routes = root.addChildren([
    // How the generated tree writes the index of a folder.
    createRoute({ ...at, path: "/runs/", staticData: good }),
    createRoute({ ...at, path: "/runs/$id", staticData: { ...good, sample: "/runs/1" } }),
    createRoute({ ...at, path: "/api/health", staticData: { kind: "api" } }),
  ]);
  const data = { title: "Runs", nav: "runs", states: ["empty"] };
  expect(pagesOf(routes)).toEqual([
    { route: "/runs", address: "/runs", ...data },
    { route: "/runs/$id", address: "/runs/1", ...data },
  ]);
});

// Checked by `just typecheck`: this says nothing when it runs.
test("the type check refuses a route that leaves its data out", () => {
  const root = createRootRoute({ staticData: { kind: "page", title: "Page not found" } });
  // @ts-expect-error: no staticData
  createRoute({ getParentRoute: () => root, path: "/runs" });
  // @ts-expect-error: no kind
  createRoute({ getParentRoute: () => root, path: "/runs", staticData: { title: "Runs" } });
});

test.each<[string, string, StaticDataRouteOption | undefined, string]>([
  ["no data", "/runs", undefined, "/runs has no staticData"],
  ["an empty list of states", "/runs", { ...good, states: [] }, "/runs lists no states"],
  ["no list of states", "/runs", { kind: "page", title: "Runs", nav: "runs" }, "lists no states"],
  ["no title", "/runs", { kind: "page", nav: "runs", states: ["empty"] }, "/runs has no title"],
  ["no nav", "/runs", { kind: "page", title: "Runs", states: ["empty"] }, "/runs has no nav"],
  ["a parameter and no sample", "/runs/$id", good, "/runs/$id has no sample"],
  [
    "a sample of another route",
    "/runs/$id",
    { ...good, sample: "/projects/1" },
    "/runs/$id has the sample /projects/1, which is not an address of it",
  ],
])("refuses a route with %s", (_, path, data, problem) => {
  expect(() => pagesOf(tree(path, data))).toThrow(problem);
});

test("names each broken route, not just the first", () => {
  const root = createRootRoute({ staticData: { kind: "page", title: "Page not found" } });
  const at = { getParentRoute: () => root };
  const routes = root.addChildren([
    createRoute({ ...at, path: "/a", staticData: { ...good, states: [] } }),
    createRoute({ ...at, path: "/b", staticData: { ...good, states: [] } }),
  ]);
  expect(() => pagesOf(routes)).toThrow(/\/a lists no states[\s\S]*\/b lists no states/);
});

test("refuses a tree without pages, in which nothing would be checked", () => {
  expect(() => pagesOf(tree("/api/health", { kind: "api" }))).toThrow("there is no page");
});
