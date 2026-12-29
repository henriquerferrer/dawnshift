// The runner: carries out the commands the app saves. Started by `just start-runner`.
import { statSync } from "node:fs";
import { join } from "node:path";
import { savePublicKey } from "../core/alerts.ts";
import { answerCommand, type Command, claimCommand, recoverCommands } from "../core/commands.ts";
import { type CommandAnswer, RunId, StartRun } from "../core/contract.ts";
import { type Db, openDb } from "../core/db/open.ts";
import { holdLock } from "../core/lock.ts";
import { beat } from "../core/runner-status.ts";
import { createDataDir, databasePath } from "../core/settings.ts";
import { updatePath } from "../core/update.ts";
import { ClaudeRunner } from "./agents/runner.ts";
import { KeepAwake } from "./awake.ts";
import { checkBeforeStart, checkContainer } from "./container/check.ts";
import { closeGate, inContainer, removeLeftovers } from "./container/container.ts";
import { checkUp } from "./doctor.ts";
import { rotateLogs } from "./logs.ts";
import { Engine, type Stages, UnfitFeature } from "./loop/engine.ts";
import { keepFresh, refresh } from "./projects/refresh.ts";
import { Alerts } from "./push/alerts.ts";
import { pushKeys } from "./push/keys.ts";
import { pushSender } from "./push/send.ts";
import { buildStage } from "./stages/build.ts";
import { checksStage } from "./stages/checks.ts";
import { fixStage } from "./stages/fix.ts";
import { mergeStage } from "./stages/merge.ts";
import { publishStage } from "./stages/publish.ts";
import { closeRun } from "./stages/pull-request.ts";
import { reviewStage } from "./stages/review.ts";
import { whenDockerRuns } from "./stages/when-docker-runs.ts";
import type { Parts } from "./stages/work.ts";
import { version } from "./version.ts";
import { removeEnded, removeWorkspace } from "./workspace/folders.ts";

const BEAT_EVERY = 5000;
const LOOK_EVERY = 500;
const ROTATE_EVERY = 60_000;

/**
 * What to do for each kind of command. The result is saved as JSON. A throw refuses the command, and
 * so does a result that JSON cannot hold.
 */
export type Handlers = Readonly<Record<string, (payload: unknown, db: Db) => unknown>>;

/** Makes this the only runner on the data folder. Returns its one connection to the database. */
export function openRunner(dir: string): Db {
  holdLock(join(dir, "runner.lock"), `another runner is already using ${dir}`);
  return openDb(databasePath(dir), "normal");
}

/**
 * Sends the heartbeat and carries out commands. `begin` starts the rest of the runner's work. While
 * an update has yet to show that it works, there is the heartbeat and nothing else.
 */
export function startRunner(
  dir: string,
  db: Db,
  handlers: Handlers,
  begin: () => void = () => {},
): void {
  const current = version();
  beat(db, current);
  setInterval(() => beat(db, current), BEAT_EVERY);
  onceReleased(dir, () => {
    recoverCommands(db);
    setInterval(() => {
      // Side by side, so that a stop does not wait for something slow.
      for (let next = claimCommand(db); next; next = claimCommand(db)) {
        void carryOut(db, next, handlers);
      }
    }, LOOK_EVERY);
    begin();
  });
}

/** Calls `fn` at once, or when the hold of an update is lifted. */
function onceReleased(dir: string, fn: () => void): void {
  // Unlike `existsSync`, this throws when it cannot tell.
  const isHeld = () => statSync(updatePath(dir), { throwIfNoEntry: false }) !== undefined;
  if (!isHeld()) {
    fn();
    return;
  }
  console.log("on hold until the update has shown that it works");
  const timer = setInterval(() => {
    if (isHeld()) return;
    clearInterval(timer);
    fn();
  }, LOOK_EVERY);
}

async function carryOut(db: Db, { id, kind, payload }: Command, handlers: Handlers): Promise<void> {
  let answer: CommandAnswer;
  try {
    const handler = Object.hasOwn(handlers, kind) ? handlers[kind] : undefined;
    if (!handler) throw new Error(`the runner does not know the command ${kind}`);
    answer = { ok: true, result: asJson(kind, await handler(payload, db)) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    answer = {
      ok: false,
      reason,
      ...(error instanceof UnfitFeature && { feature: error.feature }),
    };
  }
  answerCommand(db, id, answer);
}

/** The result as it will be read back. Throws when JSON has no form for it. */
function asJson(kind: string, result: unknown): (CommandAnswer & { ok: true })["result"] {
  try {
    // `JSON.stringify` returns undefined for a function, which `JSON.parse` then refuses.
    return JSON.parse(JSON.stringify(result ?? null));
  } catch (cause) {
    throw new Error(`${kind} was carried out, but its result cannot be saved as JSON`, { cause });
  }
}

/**
 * The runner with its loop: takes the commands about runs, works on the open one, and sends the
 * alerts. `check` throws when agents cannot work here safely. Then no run starts.
 */
export function startLoop(dir: string, stages: Stages, check = checkBeforeStart): void {
  const db = openRunner(dir);
  const handlers: Handlers = {
    refresh: async () => {
      await refresh(db, dir);
    },
    start: async (payload) => {
      const { projectId, featureId } = StartRun.parse(payload);
      await check(dir);
      return engine.start(projectId, featureId);
    },
    stop: (payload) => engine.stop(RunId.parse(payload).id),
    retry: (payload) => engine.resume(RunId.parse(payload).id, "retry"),
    test_alert: () => alerts.sendTest(),
    doctor: () => checkUp(dir),
  };
  const engine = new Engine(
    db,
    stages,
    () => refresh(db, dir),
    async (run) => {
      await closeGate(dir, run).catch(complain);
      await removeWorkspace(dir, run);
    },
    closeRun({ dir }),
  );
  const keys = pushKeys(dir);
  const alerts = new Alerts(db, pushSender(keys));
  // What can fail at the start comes before the heartbeat, which tells an update that the runner works.
  startRunner(dir, db, handlers, () => {
    savePublicKey(db, keys.publicKey);
    // Set after the timer that looks for commands and as long, so its first turn comes later: a Stop
    // that waited for a runner is carried out before any work begins.
    setInterval(() => engine.look(), LOOK_EVERY);
    setInterval(() => alerts.look(), LOOK_EVERY);
    if (process.platform === "darwin") {
      const awake = new KeepAwake(db);
      setInterval(() => awake.look(), LOOK_EVERY);
    }
    // Also what a run that ended just before the last runner did still needs.
    keepFresh(db, dir);
    // First the containers of the last runner, because an agent in one could still be writing.
    removeLeftovers(dir)
      .catch(complain)
      .then(() => removeEnded(db, dir))
      .catch(complain);
  });
}

const complain = (error: Error) => console.error(error.message);

if (import.meta.main) {
  try {
    const dir = createDataDir();
    // Before anything that can fail: a runner that ends early is started again and again.
    rotateLogs(dir);
    setInterval(() => rotateLogs(dir), ROTATE_EVERY);
    const parts: Parts = {
      dir,
      agents: new ClaudeRunner(dir),
      check: (run, role, folder) => checkContainer(dir, run, role, folder),
      inside: (run, role, command) => inContainer(dir, run, role, command),
    };
    startLoop(dir, {
      // These begin with a container.
      build: whenDockerRuns(buildStage(parts)),
      review: whenDockerRuns(reviewStage(parts)),
      fix: whenDockerRuns(fixStage(parts)),
      publish: publishStage({ dir }),
      checks: checksStage({ dir }),
      merge: mergeStage({ dir }),
    });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
