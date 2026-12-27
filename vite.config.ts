import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";
import { createDataDir, readSettings } from "./src/core/settings.ts";
import { version } from "./src/runner/version.ts";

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
        // `files` replaces Start's own list, so its `*.server.*` rule is repeated here.
        importProtection: { client: { files: ["**/*.server.*", "**/src/core/db/**"] } },
      }),
      nitro({ preset: "node-server" }),
      viteReact(),
      tailwindcss(),
    ],
  };
});
