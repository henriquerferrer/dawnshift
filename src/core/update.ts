import { join } from "node:path";

/**
 * Is there from the moment an update switches to the new version until that has shown itself to
 * work. While it is there, the runner is on hold. One version writes it and the next one's runner
 * goes by it, so the name has to stay. What is in it has to stay too: any copy of Dawnshift reads it to
 * find the version that can undo the update.
 */
export function updatePath(dir: string): string {
  return join(dir, "update.json");
}

/** Held by the one program that installs or updates. */
export const updateLock = (dir: string) => join(dir, "update.lock");

/** Holds a folder for each version that came with an update. */
export const versionsPath = (dir: string) => join(dir, "versions");
