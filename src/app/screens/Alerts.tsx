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

/**
 * What came of the last press, in words. `about` is the state that they fit: in another they go. A test
 * that failed has none, because its words can be about other devices too.
 */
type Said = { kind: "information" | "done" | "needs-you"; words: string; about?: State };

/** Whether this device gets alerts, and the way to change that. */
export function Alerts() {
  const { data: saved, isError, refetch } = useQuery(alertsQuery);
  const [browser, setBrowser] = useState<Browser | "unread">();
  const [said, setSaid] = useState<Said>();
  const [changing, setChanging] = useState(false);
  const test = useCommand();
  const part = useRef<HTMLDivElement>(null);
  const focus = useKeptFocus(part, () => part.current?.querySelector("button"));

  const look = useCallback(
    () =>
      readBrowser()
        .catch(() => "unread" as const)
        .then(setBrowser),
    [],
  );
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

  const state = stateOf(browser, saved);
  if (said && !fits(said, state)) setSaid(undefined);

  /** `change` returns what to say. What it throws is said too, for as long as the state is as it was. */
  async function press(change: () => Promise<Said>) {
    if (changing) return;
    setChanging(true);
    setSaid(undefined);
    let end: Said;
    try {
      end = await change();
      // Without a connection this waits until there is one, so it is for what was saved alone.
      if (end.kind !== "needs-you") await refetch();
    } catch (error) {
      end = { kind: "needs-you", words: (error as Error).message, about: state };
    }
    await look();
    setSaid(end);
    setChanging(false);
  }

  function sendTest() {
    setSaid(undefined);
    // The owner may have turned alerts off since, and what came of that is the later news.
    void test.send(sendTestAlert, (end) => setSaid((later) => later ?? whatCameOf(end)));
  }

  const failed = isError || browser === "unread";
  const notice: Pick<Said, "kind" | "words"> | undefined =
    isError || (failed && !said)
      ? { kind: "needs-you", words: "Whether this device gets alerts could not be read." }
      : test.progress === "slow" && !said
        ? {
            kind: "information",
            words: "The runner is at work on it. This takes longer than usual.",
          }
        : said;
  return (
    <div ref={part} {...focus} className="flex flex-col gap-4 pt-1">
      {!(failed && state === "unknown") && <Words state={state} />}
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
          kind={notice?.kind ?? "information"}
          action={
            failed && (
              <Retry
                onRetry={() => {
                  void refetch();
                  void look();
                }}
                about="reading whether it gets alerts"
              />
            )
          }
        >
          {notice?.words}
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
  browser: Browser | "unread" | undefined,
  saved: { key: string | null; endpoint: string | null } | undefined,
): State {
  if (!browser || browser === "unread") return "unknown";
  if (!browser.can) return browser.because;
  if (!saved) return "unknown";
  if (saved.key === null) return "no_key";
  // The runner drops an address that does not work any more, and a browser can lose its own.
  return browser.subscribed !== null && browser.subscribed === saved.endpoint ? "on" : "off";
}

function fits({ kind, about }: Said, state: State): boolean {
  // What went wrong is still worth saying when the state could not be read after it.
  return !about || about === state || (state === "unknown" && kind === "needs-you");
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

async function turnOn(key: string): Promise<Said> {
  // First, because a browser asks the owner only right after a tap.
  const permission = await Notification.requestPermission();
  if (permission === "denied") {
    // The panel says what to do about it, but only the notice is a status message.
    return {
      kind: "needs-you",
      words: "Alerts were blocked, so they are still off.",
      about: "blocked",
    };
  }
  if (permission !== "granted") {
    return {
      kind: "needs-you",
      words: "Alerts were not allowed, so they are still off.",
      about: "off",
    };
  }
  const subscription = await subscribe(key).catch((error: Error) => {
    throw new Error(`This browser could not set up alerts: ${error.message}`);
  });
  const known = await turnOnAlerts({ data: subscription }).catch(() => {
    throw new Error("This could not be saved. Check the connection, then try again.");
  });
  return known
    ? { kind: "done", words: "Alerts are on.", about: "on" }
    : {
        kind: "needs-you",
        words: "Dawnshift does not know the push service of this browser.",
        about: "off",
      };
}

async function turnOff(): Promise<Said> {
  await turnOffAlerts().catch(() => {
    throw new Error("Alerts could not be turned off. Check the connection, then try again.");
  });
  // Nothing is sent to it from here on, whether the browser lets go of it or not.
  await unsubscribe().catch(() => {});
  return { kind: "information", words: "Alerts are off.", about: "off" };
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
    about: "on",
  };
}
