import { resolve } from "node:path";
import type { AnyRoute } from "@tanstack/react-router";
import { runnerImport } from "vite";

/** The routes that Start found. Vite reads them because Node cannot: they import a style sheet. */
export async function readRouteTree(): Promise<AnyRoute> {
  const { module } = await runnerImport<{ routeTree: AnyRoute }>(resolve("src/routeTree.gen.ts"), {
    configFile: false,
    logLevel: "error",
    define: { __APP_VERSION__: '"test"' },
  });
  return module.routeTree;
}
