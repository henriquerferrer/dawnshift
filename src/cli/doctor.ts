// `dawnshift doctor`: whether both programs answer, and what the runner's checks find.
import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import { readAnswer, sendCommand, settleCommand } from "../core/commands.ts";
import { type CommandAnswer, Diagnosis, Health } from "../core/contract.ts";
import type { Db } from "../core/db/open.ts";
import { runnerAlive } from "../core/runner-status.ts";
import { logPath, type Settings } from "../core/settings.ts";

/** How long the runner has to take a command, in milliseconds. */
export const PATIENCE = 15_000;
/** How long it has to answer after that. The checks take about a minute when nothing hangs. */
const LONGEST = 15 * 60_000;

/**
 * Sends a command and waits for its answer. `withdrawn`: the runner did not take it. `gone`: it took
 * it, and has no heartbeat any more. `late`: it is still there, and gave no answer in time.
 */
export async function ask(
  db: Db,
  kind: string,
  longest: number,
): Promise<CommandAnswer | "withdrawn" | "gone" | "late"> {
  const id = sendCommand(db, kind);
  const deadline = Date.now() + PATIENCE;
  while (Date.now() < deadline) {
    await pause(200);
    const answer = readAnswer(db, id);
    if (answer) return answer;
  }
  for (let answer = settleCommand(db, id); ; answer = readAnswer(db, id)) {
    if (answer) return answer;
    if (!runnerAlive(db)) return "gone";
    if (Date.now() > deadline + longest) return "late";
    await pause(200);
  }
}

/** Prints what is found. Returns how many checks failed. */
export async function doctor(
  db: Db,
  dir: string,
  settings: Settings,
  longest = LONGEST,
): Promise<number> {
  const app = await checkApp(dir, settings);
  show(app);
  const [runner, ...found] = await askRunner(db, dir, longest);
  show(runner);
  found.forEach(show);
  const failed = [app, runner, ...found].filter(({ state }) => state === "failed").length;
  if (failed > 0) console.log(`\n${failed} ${failed === 1 ? "check" : "checks"} failed.`);
  return failed;
}

const LABELS = { ok: "ok", failed: "FAILED", skipped: "skipped", note: "note" };

function show({ name, state, says, fix }: Diagnosis): void {
  console.log(`${LABELS[state].padEnd(8)}${name}: ${says}`);
  if (fix) console.log(`${" ".repeat(8)}Fix: ${fix}`);
}

function stopped(dir: string, program: "app" | "runner", says: string): Diagnosis {
  const fix = `run \`just install-service\`, which starts it again; its log is ${logPath(dir, program)}`;
  return { name: `The ${program}`, state: "failed", says, fix };
}

async function checkApp(dir: string, { port, origin }: Settings): Promise<Diagnosis> {
  // Loaded here, because Node can print a warning about colors when it loads this, and the other
  // commands do without it.
  const { request } = await import("node:http");
  const says = await new Promise<string | undefined>((done) => {
    // The app refuses each other address than its own.
    const headers = origin ? { host: new URL(origin).host } : {};
    const options = { host: "127.0.0.1", port, path: "/api/health", headers, timeout: 10_000 };
    const asked = request(options, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (part) => {
        text += part;
      });
      response.on("close", () => {
        // Without an address of its own the app refuses each request.
        const isApp = isHealth(text) || (!origin && response.statusCode === 403);
        done(isApp ? undefined : `something else answers on port ${port}`);
      });
    });
    asked.on("timeout", () => asked.destroy());
    asked.on("error", () => done("it does not answer"));
    asked.end();
  });
  if (says) return stopped(dir, "app", says);
  return { name: "The app", state: "ok", says: "it answers", fix: null };
}

function isHealth(text: string): boolean {
  try {
    return Health.safeParse(JSON.parse(text)).success;
  } catch {
    return false;
  }
}

/** Whether the runner answers, and then what its checks found. */
async function askRunner(
  db: Db,
  dir: string,
  longest: number,
): Promise<[Diagnosis, ...Diagnosis[]]> {
  const rest = "the rest was not looked at";
  const off = stopped(dir, "runner", `it does not answer, so ${rest}`);
  if (!runnerAlive(db)) return [off];
  const answer = await ask(db, "doctor", longest);
  if (answer === "withdrawn") return [off];
  if (answer === "gone") {
    return [stopped(dir, "runner", `it stopped during the checks, so ${rest}`)];
  }
  if (answer === "late") {
    const says =
      "it is running, but did not finish the checks in time, so what they found is missing";
    const restart = `launchctl kickstart -k gui/${process.getuid?.()}/dawnshift.runner`;
    const fix = `run \`dawnshift doctor\` again, and if that does not help, restart the runner with \`${restart}\`; its log is ${logPath(dir, "runner")}`;
    return [{ name: "The runner", state: "failed", says, fix }];
  }
  if (!answer.ok) return [stopped(dir, "runner", `the checks did not work: ${answer.reason}`)];
  const says = "it answers, and looked at the rest";
  return [
    { name: "The runner", state: "ok", says, fix: null },
    ...z.array(Diagnosis).parse(answer.result),
  ];
}
