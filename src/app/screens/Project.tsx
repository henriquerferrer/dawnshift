import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useLinkProps, useRouter } from "@tanstack/react-router";
import { type ReactNode, type RefObject, useId, useRef, useState } from "react";
import type { Overview } from "../../core/project.ts";
import type { RunSummary } from "../../core/runs.ts";
import { type End, type Progress, useCommand } from "../commands.ts";
import { Age } from "../components/Age.tsx";
import { Retry } from "../components/screen-states.tsx";
import { Time } from "../components/Time.tsx";
import { Button, buttonLook } from "../components/ui/Button.tsx";
import { EmptyState } from "../components/ui/EmptyState.tsx";
import { ListRow } from "../components/ui/ListRow.tsx";
import { LOOKS } from "../components/ui/looks.ts";
import { Notice } from "../components/ui/Notice.tsx";
import { Tag } from "../components/ui/Tag.tsx";
import { useKeptFocus } from "../focus.ts";
import { projectQuery, refreshFeatures, startRun } from "../functions/projects.ts";
import { PROJECT } from "../route-data.ts";
import { Alerts } from "./Alerts.tsx";
import { FeatureText } from "./FeatureText.tsx";

/** What can be started, what cannot yet and why, the runs so far, and the alerts about them. */
export function Project({ id }: { id: string }) {
  const { data: project, isError, refetch } = useSuspenseQuery(projectQuery(id));
  if (!project) {
    return (
      <EmptyState
        action={
          <Link {...PROJECT} className={buttonLook("other")}>
            Open the project
          </Link>
        }
      >
        There is no project at this address.
      </EmptyState>
    );
  }
  return (
    <Lists
      id={id}
      name={project.name}
      overview={project}
      onReadAgain={isError ? () => void refetch() : undefined}
    />
  );
}

type ReadyFeature = NonNullable<Overview["list"]>["ready"][number];
/** What came of a command that was not carried out. */
type Failure = Exclude<End, { ok: true }>;
/** A press on Start: the feature, its place among the ready ones, and the runs there were then. */
type Try = { feature: ReadyFeature; place: number; runsBefore: RunSummary[] };

type ListsProps = {
  id: string;
  name: string;
  overview: Overview;
  /** Given when what is here could not be read again. Tries once more. */
  onReadAgain: (() => void) | undefined;
};

function Lists({ id, name, overview, onReadAgain }: ListsProps) {
  const { list, openRun, runs } = overview;
  const router = useRouter();
  const { progress, send } = useCommand();
  const [open, setOpen] = useState<string>();
  /** The last press on Start, until a row is opened or closed. */
  const [tried, setTried] = useState<Try & { end?: Failure }>();

  const top = useRef<HTMLDivElement>(null);
  const action = useRef<HTMLDivElement>(null);
  const focus = useKeptFocus(top, () => action.current?.querySelector<HTMLElement>("a, button"));

  const ready = [...(list?.ready ?? [])];
  // A list without the feature takes its row away, and with it what was said of the press. Not when
  // the row has something to say that the lists do not.
  const isGone = tried && !ready.some(({ id }) => id === tried.feature.id);
  const stays = tried && isHeld(tried, list?.done ?? []);
  if (isGone && !stays) setTried(undefined);
  const held = isGone && stays && tried.feature.id === open ? tried : undefined;
  // Once there was another run, "nothing was started" would seem to be about that one.
  const outdated = typeof tried?.end === "string" && (openRun !== null || hasNewRun(tried, runs));
  if (held) ready.splice(held.place, 0, held.feature);
  const notReady = list?.notReady.filter((feature) => feature.id !== held?.feature.id) ?? [];

  function toggle(feature: ReadyFeature) {
    setOpen(open === feature.id ? undefined : feature.id);
    if (progress === "idle") setTried(undefined);
  }

  /** This screen stays while the next one is read. The router's address is the next one by then. */
  function isLeaving(): boolean {
    const here = router.buildLocation({ to: "/projects/$id", params: { id } });
    return router.history.location.pathname !== here.pathname;
  }

  function start(press: Try) {
    // Kept with the first press, which is the one that counts.
    if (progress === "idle") setTried(press);
    void send(
      () => startRun({ data: { projectId: id, featureId: press.feature.id } }),
      async (end) => {
        if (typeof end === "object" && end.ok) {
          if (isLeaving()) {
            // The Project link leads back here, where a press without an end would hold its row.
            setTried(undefined);
            return;
          }
          await router.navigate(
            end.run === null ? { to: "/runs" } : { to: "/runs/$id", params: { id: `${end.run}` } },
          );
          return;
        }
        setTried({ ...press, end });
        setOpen(press.feature.id);
      },
    );
  }

  return (
    <div ref={top} {...focus} className="flex flex-col gap-8">
      <div>
        <p className="text-reading text-body wrap-anywhere">{name}</p>
        <Trouble overview={overview} onReadAgain={onReadAgain} />
      </div>
      {list && (
        <Group name="Ready">
          {ready.length > 0 ? (
            <ul>
              {ready.map((feature, place) => {
                const isTried = feature.id === tried?.feature.id;
                return (
                  <ListRow
                    key={feature.id}
                    title={`${feature.id} ${feature.title}`}
                    expanded={feature.id === open}
                    onClick={() => toggle(feature)}
                  >
                    <div className="flex flex-col gap-5 px-1 pt-3 pb-6">
                      <Start
                        action={action}
                        openRun={openRun}
                        progress={progress}
                        isTried={isTried}
                        end={isTried && !outdated ? tried?.end : undefined}
                        onStart={() => start({ feature, place, runsBefore: runs })}
                      />
                      <FeatureText text={feature.text} />
                    </div>
                  </ListRow>
                );
              })}
            </ul>
          ) : (
            <EmptyState>No feature is ready to build.</EmptyState>
          )}
        </Group>
      )}
      {notReady.length > 0 && (
        <Group name="Not ready">
          <ul>
            {notReady.map(({ id, title, reason }) => (
              <ListRow key={id} title={`${id} ${title}`} detail={reason} />
            ))}
          </ul>
        </Group>
      )}
      <Group name="Runs">
        {runs.length > 0 ? (
          <ul>
            {runs.map((run) => (
              <RunRow key={run.id} run={run} />
            ))}
          </ul>
        ) : (
          <p className="py-3 text-control text-muted">No runs yet.</p>
        )}
      </Group>
      <Group name="Alerts">
        <Alerts />
      </Group>
    </div>
  );
}

function hasNewRun({ runsBefore }: Try, runs: RunSummary[]): boolean {
  return runs.some(({ id }) => !runsBefore.some((before) => before.id === id));
}

/**
 * Whether the row of a feature that is not listed as ready any more stays, until it is closed: while
 * the press is under way, and when the feature itself was the reason to refuse it. Once the feature is
 * done, it stays only if that was the reason.
 */
function isHeld({ feature, end }: Try & { end?: Failure }, done: string[]): boolean {
  if (!end) return true;
  if (typeof end === "string" || !end.feature) return false;
  return end.feature === "done" || !done.includes(feature.id);
}

function Group({ name, children }: { name: string; children: ReactNode }) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-1">
      <h2 id={heading} className="text-reading font-semibold">
        {name}
      </h2>
      {children}
    </section>
  );
}

function whyNotStarted(end: Failure): string {
  if (end === "withdrawn") return "The runner is not answering, so nothing was started.";
  if (end === "no_reply") {
    return "No reply came, so it may be that the run starts all the same. Check the connection before you try again.";
  }
  return `Not started: ${end.reason}`;
}

type StartProps = {
  action: RefObject<HTMLDivElement | null>;
  openRun: Overview["openRun"];
  progress: Progress;
  /** Whether it is this feature that was last started. */
  isTried: boolean;
  /** What came of that, unless it is still under way or not worth saying any more. */
  end: Failure | undefined;
  onStart: () => void;
};

/** The way to start a feature, or to the run that has to end first. */
function Start({ action, openRun, progress, isTried, end, onStart }: StartProps) {
  const starting = isTried && progress !== "idle";
  const slow = starting && progress === "slow";
  const words = slow
    ? "The runner is at work on it. This takes longer than usual."
    : !starting && end && whyNotStarted(end);
  return (
    <div ref={action} className="flex flex-col">
      {/* A run that this press started is not one to wait for: the page goes to it. */}
      {openRun && !starting ? (
        <>
          <p className="pb-3 text-control text-body wrap-anywhere">
            {openRun.feature_id} {openRun.feature_title} is still open. One run can be open at a
            time.
          </p>
          <Link to="/runs/$id" params={{ id: String(openRun.id) }} className={buttonLook("main")}>
            Open run {openRun.id}
          </Link>
        </>
      ) : (
        <Button kind="main" busy={progress !== "idle"} onClick={onStart}>
          {starting ? "Starting" : "Start"}
        </Button>
      )}
      {/* These stay without words, so that a screen reader hears the words when they come. */}
      <p role="status" className="sr-only">
        {starting && "Starting"}
      </p>
      <div className={words ? "pt-3 whitespace-pre-line" : ""}>
        <Notice kind={slow ? "information" : "needs-you"}>{words}</Notice>
      </div>
    </div>
  );
}

/** Says that the lists may be old, or are not there, and offers to read them again. */
function Trouble({ overview, onReadAgain }: Pick<ListsProps, "overview" | "onReadAgain">) {
  const { list, reason, readAt, now } = overview;
  const { progress, send } = useCommand();
  /** What came of Check again. */
  const [failure, setFailure] = useState<Failure>();
  const unread = reason !== null || !list;
  if (!unread && failure) setFailure(undefined);

  function checkAgain() {
    setFailure(undefined);
    void send(refreshFeatures, (end) => {
      if (typeof end === "string" || !end.ok) setFailure(end);
    });
  }

  const words = onReadAgain
    ? "This page could not be read again. What you see may be out of date."
    : unread && [whatIsUnread(overview), failure && whyNotChecked(failure)].join(" ").trim();
  // The runner can refuse to check for a reason that it does not save.
  const refusal = typeof failure === "object" ? failure.reason : null;
  const reasons = new Set([reason, refusal].filter((text) => text !== null));
  return (
    <div className={`flex flex-col gap-2 ${words ? "pt-3" : ""}`}>
      <Notice
        kind={reason === null && !failure && !onReadAgain ? "information" : "needs-you"}
        action={
          onReadAgain ? (
            <Retry onRetry={onReadAgain} />
          ) : (
            unread && (
              <Button busy={progress !== "idle"} onClick={checkAgain}>
                {progress === "idle" ? "Check again" : "Checking"}
              </Button>
            )
          )
        }
      >
        {words}
      </Notice>
      {/* Apart from the notice, where a screen reader would say the age each time it changes. */}
      {reason !== null && readAt !== null && (
        <p className="text-small text-muted">
          This list is from <Age since={readAt} now={now} />.
        </p>
      )}
      {[...reasons].map((text) => (
        <p key={text} className="text-small text-muted whitespace-pre-line wrap-anywhere">
          {text}
        </p>
      ))}
    </div>
  );
}

function whatIsUnread({ list, reason }: Overview): string {
  if (reason === null) return "The features of this project have not been read yet.";
  return list ? "The features could not be read again." : "The features could not be read.";
}

function whyNotChecked(failure: Failure): string {
  if (failure === "withdrawn") return "The runner is not answering, so nothing was checked.";
  if (failure === "no_reply") return "No reply came. Check the connection, then try again.";
  return "Checked again, and it still does not work.";
}

function RunRow({ run }: { run: RunSummary }) {
  const { href, onClick } = useLinkProps({ to: "/runs/$id", params: { id: String(run.id) } });
  // While a run goes on, what it says of itself is about one try of a stage.
  const reason = (run.ended_at !== null || run.status === "stuck") && run.reason;
  return (
    <ListRow
      {...(href && { href })}
      {...(onClick && { onClick })}
      title={`${run.feature_id} ${run.feature_title}`}
      detail={
        <>
          Run {run.id} ·{" "}
          {run.ended_at === null ? (
            <>
              {LOOKS[run.stage].words}, started <Time at={run.started_at} day />
            </>
          ) : (
            <Time at={run.ended_at} day />
          )}
          {reason && (
            <span className="mt-1 line-clamp-3 text-control text-body whitespace-pre-line">
              {reason}
            </span>
          )}
        </>
      }
      end={<Tag name={run.status} />}
    />
  );
}
