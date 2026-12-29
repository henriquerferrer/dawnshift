import { type QueryClient, QueryObserver, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { type Answer, answerQuery, settle } from "./functions/commands.ts";

/** How long the runner has to answer before the page takes a command back, in milliseconds. */
const PATIENCE = 15_000;
/** How long to wait before the page asks again what became of a command it could not take back. */
const ASK_AGAIN = 2000;

/**
 * What became of a command. `withdrawn`: the runner did not take it, and will not. `no_reply`: it is
 * not known whether it was saved.
 */
export type End = Answer | "withdrawn" | "no_reply";

/** `slow`: the runner has the command, and has not answered in the time that is normal. */
export type Progress = "idle" | "waiting" | "slow";

/** For a button that sends a command. One is under way at a time: `send` ignores a second press. */
export function useCommand(): {
  progress: Progress;
  /** `save` saves the command and returns its id. `onEnd` is not called on a page that was left. */
  send: (save: () => Promise<number>, onEnd: (end: End) => void | Promise<void>) => Promise<void>;
} {
  const client = useQueryClient();
  const [progress, setProgress] = useState<Progress>("idle");
  // Not the state: a second press can come before the first has changed that.
  const busy = useRef(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return {
    progress,
    send: async (save, onEnd) => {
      if (busy.current) return;
      busy.current = true;
      setProgress("waiting");
      try {
        const slow = () => setProgress("slow");
        const end = await follow(client, save, slow, () => here.current);
        if (end && here.current) await onEnd(end);
      } finally {
        busy.current = false;
        setProgress("idle");
      }
    },
  };
}

/** Returns undefined when the page was left before the end. */
async function follow(
  client: QueryClient,
  save: () => Promise<number>,
  onSlow: () => void,
  isHere: () => boolean,
): Promise<End | undefined> {
  const pressed = Date.now();
  const saving = save();
  const id = await Promise.race([saving, pause(PATIENCE)]).catch(() => undefined);
  if (id === undefined) {
    // The owner is told that it is not known. If the reply comes after all, nothing may start.
    saving.then((late) => settle({ data: late })).catch(() => {});
    return "no_reply";
  }
  let answer = await answerWithin(client, id, PATIENCE - (Date.now() - pressed));
  while (!answer) {
    try {
      const end = await settle({ data: id });
      if (end) return end;
      onSlow();
    } catch {
      // Whether it was taken back is not known, so it is asked again.
    }
    if (!isHere()) return undefined;
    answer = await answerWithin(client, id, ASK_AGAIN);
  }
  return answer;
}

const pause = (ms: number) => new Promise<undefined>((done) => setTimeout(done, ms, undefined));

/** The runner's signal has the query read again, as it does for what a screen shows. */
function answerWithin(client: QueryClient, id: number, ms: number): Promise<Answer | undefined> {
  return new Promise((resolve) => {
    const end = (answer?: Answer) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(answer);
    };
    const timer = setTimeout(() => end(), ms);
    const unsubscribe = new QueryObserver(client, answerQuery(id)).subscribe(({ data }) => {
      if (data) end(data);
    });
  });
}
