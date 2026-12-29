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

/**
 * For a button that sends a command. One is under way at a time: `send` ignores a second press.
 * With `stands` the command is never taken back, and waits for a runner that is not there.
 */
export function useCommand({ stands = false } = {}): {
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
        const end = await follow(client, save, stands, slow, () => here.current);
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
  stands: boolean,
  onSlow: () => void,
  isHere: () => boolean,
): Promise<End | undefined> {
  const pressed = Date.now();
  const saving = save();
  const id = await Promise.race([saving, pause(PATIENCE)]).catch(() => undefined);
  if (id === undefined) {
    // The owner is told that it is not known. If the reply comes after all, nothing may start.
    if (!stands) saving.then((late) => settle({ data: late })).catch(() => {});
    return "no_reply";
  }
  let answer = await answerOr(client, id, pause(PATIENCE - (Date.now() - pressed)));
  while (!answer && stands) {
    onSlow();
    if (!isHere()) return undefined;
    // Each time around, the answer is asked for again.
    answer = await answerOr(client, id, pause(PATIENCE));
  }
  while (!answer) {
    // On a silent connection the request may hang, so the answer is still listened for. When the
    // request fails or is given up, it is not known what it did, so it is asked again.
    const tooLong = new AbortController();
    void pause(PATIENCE).then(() => tooLong.abort());
    const settling = settle({ data: id, signal: tooLong.signal }).catch(() => undefined);
    const end = await answerOr(client, id, settling);
    if (end) return end;
    if (end === null) onSlow();
    if (!isHere()) return undefined;
    answer = await answerOr(client, id, pause(ASK_AGAIN));
  }
  return answer;
}

const pause = (ms: number) => new Promise<undefined>((done) => setTimeout(done, ms, undefined));

/**
 * The command's answer, or what `other` gives if that comes first. The runner's signal has the query
 * read again, as it does for what a screen shows.
 */
function answerOr<T>(client: QueryClient, id: number, other: Promise<T>): Promise<Answer | T> {
  let unsubscribe = () => {};
  const answer = new Promise<Answer>((resolve) => {
    unsubscribe = new QueryObserver(client, answerQuery(id)).subscribe(({ data }) => {
      if (data) resolve(data);
    });
  });
  return Promise.race([answer, other]).finally(unsubscribe);
}
