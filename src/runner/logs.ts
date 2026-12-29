// Keeps the logs of the two services small. launchd writes them, and does not do that itself.
import { copyFileSync, statSync, truncateSync } from "node:fs";
import { logPath } from "../core/settings.ts";

/** The size at which a log becomes the old one, in bytes. */
const FULL = 5 * 1024 * 1024;

/**
 * Moves the text of each log that is too large to `<name>.log.1`, in place of what is there. The file
 * itself stays, because launchd has it open. It adds at the end, which is then the beginning again. A
 * line that is written between the two steps is lost.
 */
export function rotateLogs(dir: string, full = FULL): void {
  for (const program of ["app", "runner"] as const) {
    const log = logPath(dir, program);
    try {
      const size = statSync(log, { throwIfNoEntry: false })?.size ?? 0;
      if (size <= full) continue;
      copyFileSync(log, `${log}.1`);
      truncateSync(log);
    } catch (error) {
      // Such as on a full disk. The runner has more important things to do.
      console.error(`${log} is not made smaller: ${(error as Error).message}`);
    }
  }
}
