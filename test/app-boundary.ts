// Follows the imports of the app's own files, for app-boundary.test.ts.
import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseSync } from "vite";

const PROCESS_MODULES = /^(node:)?(child_process|cluster)$/;

function importsOf(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const { errors, module } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`cannot read ${file}: ${errors[0]?.message}`);
  const names = [
    ...module.staticImports.map((found) => found.moduleRequest.value),
    ...module.staticExports.flatMap((found) =>
      found.entries.flatMap(({ moduleRequest }) => moduleRequest?.value ?? []),
    ),
  ];
  for (const { moduleRequest } of module.dynamicImports) {
    const text = source.slice(moduleRequest.start, moduleRequest.end);
    const name = /^(["'`])([^"'`$]*)\1$/.exec(text)?.[2];
    if (name === undefined) throw new Error(`${file} imports ${text}, which cannot be followed`);
    names.push(name);
  }
  return [...new Set(names)];
}

/** Each forbidden import that the app reaches, as the chain of files that leads to it. */
export function forbiddenImports(root: string): string[] {
  const own = [
    "src/app/**/*.{ts,tsx}",
    "src/routes/**/*.{ts,tsx}",
    "src/start.ts",
    "src/server.ts",
  ];
  const start = globSync(own, { cwd: root }).filter((file) => !/\.test\.tsx?$/.test(file));
  const found: string[] = [];
  const seen = new Set<string>();
  const visit = (file: string, chain: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    const here = [...chain, relative(root, file)];
    for (const name of importsOf(file)) {
      if (PROCESS_MODULES.test(name)) found.push([...here, name].join(" > "));
      if (!name.startsWith(".")) continue;
      const target = resolve(dirname(file), name);
      if (relative(root, target).startsWith(join("src", "runner"))) {
        found.push([...here, relative(root, target)].join(" > "));
      } else if (/\.tsx?$/.test(target)) {
        visit(target, here);
      } else if (!/\.(css|json)(\?\w+)?$/.test(name)) {
        throw new Error(`${file} imports ${name}, which cannot be followed`);
      }
    }
  };
  if (!start.includes("src/start.ts")) throw new Error(`${root} has no src/start.ts`);
  for (const file of start) visit(join(root, file), []);
  return found;
}
