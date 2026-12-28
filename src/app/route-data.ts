import { type AnyRoute, type AnyRouteMatch, createRouter } from "@tanstack/react-router";

/** An entry of the main navigation. */
export type Entry = "waiting" | "runs" | "project";

/** Where the project is. A placeholder until F1.14 reads which project there is. */
export const PROJECT = { to: "/projects/$id", params: { id: "1" } } as const;

/** What a screen can have to say about the data it reads. */
export type State = "ready" | "loading" | "empty" | "failed";

declare module "@tanstack/react-router" {
  /**
   * What each route says about itself. Because `kind` is required here, so is `staticData` on a
   * route. An interface cannot be one of two shapes, so `pagesOf` checks what a page needs further.
   */
  interface StaticDataRouteOption {
    /** `api` is a server route, which has no screen. */
    kind: "page" | "api";
    /** The page's `h1`, and its name in the browser's tab. */
    title?: string;
    /** The entry of the navigation that is marked as current. `none`: a page without navigation. */
    nav?: Entry | "none";
    /** Each state the page can be in. `e2e/surface-contract.spec.ts` puts it in each of them. */
    states?: readonly State[];
    /** For a route with a parameter: an address of it. */
    sample?: string;
  }
}

export type PageRoute = {
  /** The path as the route has it, with the names of its parameters. */
  route: string;
  /** Where to open it. */
  address: string;
  title: string;
  nav: Entry | "none";
  states: readonly State[];
};

/** The route on screen. An address with more after it than its route knows shows "not found". */
export function screenOf<Match extends Pick<AnyRouteMatch, "_notFound">>(
  matches: readonly Match[],
): Match | undefined {
  return matches.find((match) => match._notFound) ?? matches.at(-1);
}

function leadsTo(address: string, route: string): boolean {
  const parts = address.split("/");
  const names = route.split("/");
  return (
    parts.length === names.length &&
    names.every((name, index) => (name.startsWith("$") ? parts[index] : name === parts[index]))
  );
}

/** The pages of a route tree. Throws, naming each problem, when a route's data is not complete. */
export function pagesOf(routeTree: AnyRoute): PageRoute[] {
  const pages: PageRoute[] = [];
  const problems: string[] = [];
  for (const found of Object.values(createRouter({ routeTree }).routesById)) {
    const { isRoot, fullPath, options } = found as AnyRoute;
    if (isRoot) continue;
    const route = fullPath.replace(/(?<=.)\/$/, "");
    if (!options.staticData) {
      problems.push(`${route} has no staticData`);
      continue;
    }
    const { kind, title, nav, states = [], sample } = options.staticData;
    if (kind === "api") continue;
    if (!title) problems.push(`${route} has no title`);
    if (!nav) problems.push(`${route} has no nav`);
    if (states.length === 0) problems.push(`${route} lists no states`);
    if (route.includes("$") && !sample) problems.push(`${route} has no sample`);
    if (sample && !leadsTo(sample, route)) {
      problems.push(`${route} has the sample ${sample}, which is not an address of it`);
    }
    if (title && nav) pages.push({ route, address: sample ?? route, title, nav, states });
  }
  if (pages.length === 0) problems.push("there is no page");
  if (problems.length > 0) throw new Error(`Routes that break the rules:\n${problems.join("\n")}`);
  return pages;
}
