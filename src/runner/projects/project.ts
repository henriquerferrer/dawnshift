import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { ProjectName, projectsPath } from "../../core/project.ts";
import { hostProblem } from "../container/gate.ts";

const Project = ProjectName.extend({
  /** The address that git fetches the project from. */
  repo: z
    .string()
    .regex(/^[^-]/)
    .refine((repo) => !/^https?:\/\/[^/]*@/i.test(repo), "has a login in it"),
  defaultBranch: z.string().regex(/^[^-]/),
  /** Dawnshift's own clone. In the file, the path is relative to the data folder. */
  checkout: z.string().min(1),
  /** The hosts that the project's agents may reach. */
  allowedHosts: z.array(
    z.string().superRefine((host, context) => {
      const message = hostProblem(host);
      if (message) context.addIssue({ code: "custom", message });
    }),
  ),
  /** The programs that the project's agents need in their image. `dawnshift doctor` looks for them. */
  tools: z.array(z.string().regex(/^[\w.+-]+$/)).optional(),
});
export type Project = z.infer<typeof Project>;

/** The project in `projects.json`, in the data folder `dir`. There is exactly one. */
export function readProject(dir: string): Project {
  const path = projectsPath(dir);
  try {
    const [project] = z.tuple([Project]).parse(JSON.parse(readFileSync(path, "utf8")));
    const checkout = resolve(dir, project.checkout);
    if (!isInside(dir, checkout)) {
      throw new Error(`the checkout ${project.checkout} is not inside the data folder`);
    }
    return { ...project, checkout };
  } catch (error) {
    throw new Error(`cannot use ${path}: ${(error as Error).message}`, { cause: error });
  }
}

/** Whether `path`, which need not exist yet, is in `dir` also after following links. */
function isInside(dir: string, path: string): boolean {
  return path.startsWith(resolve(dir) + sep) && realPath(path).startsWith(realPath(dir) + sep);
}

/** Where `path`, which need not exist yet, is after following links. */
export function realPath(path: string): string {
  let existing = path;
  while (!existsSync(existing)) existing = dirname(existing);
  // The native one also gives the names as the disk has them, where that ignores capitals.
  return resolve(realpathSync.native(existing), relative(existing, path));
}
