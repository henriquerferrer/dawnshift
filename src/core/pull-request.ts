import { readFileSync } from "node:fs";
import { z } from "zod";
import { projectsPath } from "./project.ts";

/** What is needed here of `projects.json`. The runner reads the whole entry. */
const Entry = z.tuple([z.object({ id: z.string(), repo: z.string() })]);

/** The ways in which git can get to a project on GitHub. */
const ON_GITHUB =
  /^(?:https:\/\/|git@|ssh:\/\/git@)github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

/**
 * The address on GitHub that the number of a pull request of the project goes behind. Null when
 * there is none to tell: a link that is missing must not take the screen with it.
 */
export function pullRequestsOf(dir: string, projectId: string): string | null {
  let entry: z.infer<typeof Entry>[0];
  try {
    [entry] = Entry.parse(JSON.parse(readFileSync(projectsPath(dir), "utf8")));
  } catch {
    return null;
  }
  const name = ON_GITHUB.exec(entry.repo)?.[1];
  return entry.id === projectId && name ? `https://github.com/${name}/pull/` : null;
}
