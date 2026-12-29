import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { build, defineConfig, type Plugin } from "vite";
import { createDataDir, readSettings } from "./src/core/settings.ts";
import { version } from "./src/runner/version.ts";

/** Where the build goes. A demo has one of its own, because the app may be running from the other. */
const output = process.env.DAWNSHIFT_BUILD_DIR || join(import.meta.dirname, ".output");

/** The server functions of the app, which `namedFunction` hears of during a build. */
const serverFunctions = new Map<string, { id: string; name: string; file: string }>();

/** Start asks this for the id of each server function that it finds. The hook is experimental. */
function namedFunction({ filename, functionName }: { filename: string; functionName: string }) {
  const id = createHash("sha256").update(`${filename}--${functionName}`).digest("hex");
  const name = functionName.replace(/_createServerFn_handler/, "");
  serverFunctions.set(id, { id, name, file: filename });
  return id;
}

/** Writes them next to the built app, for the tests that go through all of them. */
const listServerFunctions: Plugin = {
  name: "list-server-functions",
  buildApp: {
    order: "post",
    async handler() {
      const list = JSON.stringify([...serverFunctions.values()], null, 2);
      writeFileSync(join(output, "server-functions.json"), `${list}\n`);
    },
  },
};

/** The service worker as one script without imports, which is what each browser takes. */
async function buildServiceWorker(): Promise<string> {
  const entry = join(import.meta.dirname, "src/app/sw.ts");
  const built = await build({
    configFile: false,
    publicDir: false,
    logLevel: "warn",
    build: { write: false, lib: { entry, formats: ["iife"], name: "sw" } },
  });
  const [chunk] = [built].flat().flatMap((result) => ("output" in result ? result.output : []));
  if (chunk?.type !== "chunk") throw new Error("the service worker was not built");
  return chunk.code;
}

/**
 * Serves it from the root address, so that it is in charge of every page. It is built apart from
 * the app: Start refuses a second entry in the app's own build.
 */
const serviceWorker: Plugin = {
  name: "service-worker",
  configureServer({ middlewares }) {
    middlewares.use("/sw.js", (_, response, next) => {
      buildServiceWorker().then((code) => {
        response.setHeader("Content-Type", "text/javascript");
        response.end(code);
      }, next);
    });
  },
  async generateBundle() {
    if (this.environment.name !== "client") return;
    this.emitFile({ type: "asset", fileName: "sw.js", source: await buildServiceWorker() });
  },
};

export default defineConfig(({ command }) => {
  // Nitro's plugin prefers an inherited PORT over the port from the settings below.
  if (command === "serve") delete process.env.PORT;
  return {
    define: { __APP_VERSION__: JSON.stringify(version()) },
    ...(command === "serve" && {
      server: { host: "127.0.0.1", port: readSettings(createDataDir()).port, strictPort: true },
    }),
    plugins: [
      tanstackStart({
        // TypeScript's NodeNext wants extensions in the generated route tree too.
        // All screens come with the first page: one that has yet to be fetched cannot open while the
        // connection is lost, and the router then loads a new page, which fails too.
        router: { addExtensions: true, codeSplittingOptions: { defaultBehavior: [] } },
        serverFns: { generateFunctionId: namedFunction },
        // `files` replaces Start's own list, so its `*.server.*` rule is repeated here.
        importProtection: { client: { files: ["**/*.server.*", "**/src/core/db/**"] } },
      }),
      nitro({ preset: "node-server", output: { dir: output } }),
      viteReact(),
      tailwindcss(),
      serviceWorker,
      listServerFunctions,
    ],
  };
});
