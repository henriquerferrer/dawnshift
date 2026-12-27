import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, type Plugin } from "vite";
import { createDataDir, readSettings } from "./src/core/settings.ts";
import { version } from "./src/runner/version.ts";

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
    async handler({ config }) {
      const list = JSON.stringify([...serverFunctions.values()], null, 2);
      writeFileSync(join(config.root, ".output/server-functions.json"), `${list}\n`);
    },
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
      nitro({ preset: "node-server" }),
      viteReact(),
      tailwindcss(),
      listServerFunctions,
    ],
  };
});
