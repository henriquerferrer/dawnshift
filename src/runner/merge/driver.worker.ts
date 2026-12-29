// Asks for one tick in a process of its own, for driver.test.ts to kill.
import { tick } from "./driver.ts";
import type { Programs } from "./github.ts";

const [dir, pr, programs] = process.argv.slice(2) as [string, string, string];
await tick(dir, Number(pr), JSON.parse(programs) as Programs);
