// The gallery of shared controls, for development and its tests. The app's build does not see it.
import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const project = import.meta.dirname;

export default defineConfig({
  root: join(project, "src/app/gallery"),
  // Not the app's cache: `just dev` may be running at the same time.
  cacheDir: join(project, "node_modules/.vite-gallery"),
  server: { host: "127.0.0.1", fs: { allow: [project] } },
  plugins: [viteReact(), tailwindcss()],
});
