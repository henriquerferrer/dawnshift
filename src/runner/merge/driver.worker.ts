// Asks for one tick in a process of its own, for driver.test.ts to kill.
import { type Programs, tick } from "./driver.ts";

const [dir, pr, programs] = process.argv.slice(2) as [string, string, string];
await tick(dir, Number(pr), JSON.parse(programs) as Programs);
