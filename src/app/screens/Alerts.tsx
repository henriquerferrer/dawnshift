import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type End, useCommand } from "../commands.ts";
import { Retry } from "../components/screen-states.tsx";
import { Button } from "../components/ui/Button.tsx";
import { Notice } from "../components/ui/Notice.tsx";
import { useKeptFocus } from "../focus.ts";
import { alertsQuery, sendTestAlert, turnOffAlerts, turnOnAlerts } from "../functions/alerts.ts";
import { type Browser, readBrowser, subscribe, unsubscribe } from "../push.ts";

const WHEN = "when a run asks you something, gets stuck or has finished";

/** What came of the last press, in words. */
type Said = { kind: "information" | "done" | "needs-you"; words: string };

/** Whether this device gets alerts, and the way to change that. */
export function Alerts() {
  const { data: saved, isError, refetch } = useQuery(alertsQuery);
  const [browser, setBrowser] = useState<Browser>();
  const [said, setSaid] = useState<Said>();
  const [changing, setChanging] = useState(false);
  const test = useCommand();
  const part = useRef<HTMLDivElement>(null);
  const focus = useKeptFocus(part, () => part.current?.querySelector("button"));

  const look = useCallback(() => readBrowser().then(setBrowser), []);
  useEffect(() => {
    void look();
    // The owner may come back from the settings, where they allowed alerts or blocked them.
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [look]);

  /** `change` returns what to say. What it throws is said too. */
  async function press(change: () => Promise<Said | undefined>) {
    if (changing) return;
    setChanging(true);
    setSaid(undefined);
    let end: Said | undefined;
    try {
      end = await change();
      // Without a connection this waits until there is one, so it is for what was saved alone.
      if (end && end.kind !== "needs-you") await refetch();
    } catch (error) {
      end = { kind: "needs-you", words: (error as Error).message };
    }
    await look();
    setSaid(end);
    setChanging(false);
  }

  function sendTest() {
    setSaid(undefined);
    void test.send(sendTestAlert, (end) => setSaid(whatCameOf(end)));
  }

  const state = stateOf(browser, saved);
  const words = isError
    ? "Whether this device gets alerts could not be read."
    : test.progress === "slow"
      ? "The runner is at work on it. This takes longer than usual."
      : said?.words;
  return (
    <div ref={part} {...focus} className="flex flex-col gap-4 pt-1">
      {!(isError && state === "unknown") && <Words state={state} />}
      {saved?.key && state === "off" && (
        <Actions>
          <Button busy={changing} onClick={() => press(() => turnOn(saved.key as string))}>
            {changing ? "Turning on" : "Turn on alerts"}
          </Button>
        </Actions>
      )}
      {state === "on" && (
        <Actions>
          <Button busy={changing || test.progress !== "idle"} onClick={sendTest}>
            {test.progress === "idle" ? "Send a test alert" : "Sending"}
          </Button>
          <Button busy={changing} onClick={() => press(turnOff)}>
            {changing ? "Turning off" : "Turn off"}
          </Button>
        </Actions>
      )}
      <div className="whitespace-pre-line">
        <Notice
          kind={isError ? "needs-you" : (said?.kind ?? "information")}
          action={
            isError && (
              <Retry onRetry={() => void refetch()} about="reading whether it gets alerts" />
            )
          }
        >
          {words}
        </Notice>
      </div>
    </div>
  );
}

const Actions = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-wrap gap-2">{children}</div>
);

type State = "unknown" | "no_key" | "on" | "off" | Extract<Browser, { can: false }>["because"];

function stateOf(
  browser: Browser | undefined,
  saved: { key: string | null; endpoint: string | null } | undefined,
): State {
  if (!browser) return "unknown";
  if (!browser.can) return browser.because;
  if (!saved) return "unknown";
  if (saved.key === null) return "no_key";
  // The runner drops an address that does not work any more, and a browser can lose its own.
  return browser.subscribed !== null && browser.subscribed === saved.endpoint ? "on" : "off";
}

function Words({ state }: { state: State }) {
  if (state === "not_installed") {
    return (
      <div className="text-control text-body">
        <p>
          An iPhone or iPad shows alerts from Dawnshift once it is on the home screen. To put it
          there:
        </p>
        <ol className="list-decimal pt-2 pl-6">
          <li>Tap Share in the browser.</li>
          <li>Tap Add to Home Screen.</li>
          <li>
            Open Dawnshift from its new icon, and turn on alerts there. If it asks for a code, run{" "}
            <b className="font-semibold">dawnshift pair</b> again.
          </li>
        </ol>
      </div>
    );
  }
  return <p className="text-control text-body">{WORDS[state]}</p>;
}

const WORDS: Record<Exclude<State, "not_installed">, string> = {
  unknown: "Looking whether this device gets alerts.",
  no_key: "This device gets no alerts. You can turn them on once the runner has started.",
  on: `This device gets an alert ${WHEN}.`,
  off: `This device gets no alerts. Dawnshift can send it one ${WHEN}.`,
  blocked:
    "Alerts from Dawnshift are blocked on this device. Allow its notifications in the settings of the browser or the device, then come back here.",
  unsupported: "This browser cannot show alerts.",
};

async function turnOn(key: string): Promise<Said | undefined> {
  // First, because a browser asks the owner only right after a tap.
  const permission = await Notification.requestPermission();
  // The panel says that they are blocked.
  if (permission === "denied") return undefined;
  if (permission !== "granted") {
    return { kind: "needs-you", words: "Alerts were not allowed, so they are still off." };
  }
  const subscription = await subscribe(key).catch((error: Error) => {
    throw new Error(`This browser could not set up alerts: ${error.message}`);
  });
  const known = await turnOnAlerts({ data: subscription }).catch(() => {
    throw new Error("This could not be saved. Check the connection, then try again.");
  });
  return known
    ? { kind: "done", words: "Alerts are on." }
    : { kind: "needs-you", words: "Dawnshift does not know the push service of this browser." };
}

async function turnOff(): Promise<Said> {
  await turnOffAlerts().catch(() => {
    throw new Error("Alerts could not be turned off. Check the connection, then try again.");
  });
  // Nothing is sent to it from here on, whether the browser lets go of it or not.
  await unsubscribe().catch(() => {});
  return { kind: "information", words: "Alerts are off." };
}

function whatCameOf(end: End): Said {
  if (end === "withdrawn") {
    return { kind: "needs-you", words: "The runner is not answering, so nothing was sent." };
  }
  if (end === "no_reply") {
    return {
      kind: "needs-you",
      words: "No reply came, so it may be that the alert is sent all the same.",
    };
  }
  if (!end.ok) return { kind: "needs-you", words: `The test did not work: ${end.reason}` };
  return {
    kind: "done",
    words: "Sent to each device that gets alerts. It can take a few seconds to arrive.",
  };
}
