import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, Navigate, useHydrated, useLocation } from "@tanstack/react-router";
import { type ReactNode, useId, useRef, useState } from "react";
import type { EventKind, Stage, Status } from "../../core/contract.ts";
import type { RunEvent } from "../../core/runs.ts";
import { type End, useCommand } from "../commands.ts";
import { Duration } from "../components/Duration.tsx";
import { KeepsPlace } from "../components/KeepsPlace.tsx";
import { LongText } from "../components/LongText.tsx";
import { Retry } from "../components/screen-states.tsx";
import { Time } from "../components/Time.tsx";
import { Button, buttonLook } from "../components/ui/Button.tsx";
import { ConfirmDialog } from "../components/ui/ConfirmDialog.tsx";
import { EmptyState } from "../components/ui/EmptyState.tsx";
import { LOOKS } from "../components/ui/looks.ts";
import { Notice } from "../components/ui/Notice.tsx";
import { StageIcon } from "../components/ui/StageIcon.tsx";
import { Tag } from "../components/ui/Tag.tsx";
import { useKeptFocus } from "../focus.ts";
import { type RunView, retryRun, runQuery, runToShowQuery, stopRun } from "../functions/runs.ts";
import { PROJECT } from "../route-data.ts";

/** What happens in a run, with the ways to stop it and to try again. */
export function Run({ id }: { id: number }) {
  const { data: view, isError, refetch } = useSuspenseQuery(runQuery(id));
  if (!view) return <NoRun />;
  return <Shown view={view} onReadAgain={isError ? () => void refetch() : undefined} />;
}

export function NoRun() {
  return <EmptyState action={<ToProject />}>There is no run at this address.</EmptyState>;
}

/** Leads on to the first run when it starts, unless the owner is on the way to another screen. */
export function NoRuns() {
  const { data: id, isError, refetch } = useSuspenseQuery(runToShowQuery);
  // This screen stays while the next one is read. The router's address is the next one by then.
  const isHere = useLocation({ select: ({ pathname }) => pathname === "/runs" });
  const part = useRef<HTMLDivElement>(null);
  const focus = useKeptFocus(part, () => null);
  return (
    <div ref={part} {...focus}>
      <Unread onReadAgain={isError ? () => void refetch() : undefined}>
        Whether there is a run could not be read again.
      </Unread>
      {id === null ? (
        <EmptyState action={<ToProject />}>No runs yet.</EmptyState>
      ) : (
        isHere && <Navigate to="/runs/$id" params={{ id: String(id) }} replace />
      )}
    </div>
  );
}

type UnreadProps = {
  /** Given when a read failed. Tries once more. */
  onReadAgain: (() => void) | undefined;
  /** What goes behind "Retry" for a screen reader. */
  about?: string | undefined;
  children: string;
};

/** Says that what is on screen could not be read again. Without a failure it takes no room. */
function Unread({ onReadAgain, about, children }: UnreadProps) {
  return (
    <div className={onReadAgain && "pb-5"}>
      <Notice
        kind="needs-you"
        action={onReadAgain && <Retry onRetry={onReadAgain} about={about} />}
      >
        {onReadAgain && children}
      </Notice>
    </div>
  );
}

function ToProject() {
  return (
    <Link {...PROJECT} className={buttonLook("other")}>
      Open the project
    </Link>
  );
}

/** What came of a command that was not carried out. */
type Failure = Exclude<End, { ok: true }>;

type ShownProps = {
  view: RunView;
  /** Given when the run could not be read again. Tries once more. */
  onReadAgain: (() => void) | undefined;
};

function Shown({ view, onReadAgain }: ShownProps) {
  const { now, run, events, pullRequests } = view;
  const { id, status, stage, reason } = run;
  const isOpen = run.ended_at === null;
  const client = useQueryClient();
  // A Stop is meant to wait for a runner that is not there.
  const stop = useCommand({ stands: true });
  const retry = useCommand();
  const [notStopped, setNotStopped] = useState<Failure>();
  const [notRetried, setNotRetried] = useState<Failure>();
  // What was said about Retry is not about the next time that the run is stuck.
  if (status !== "stuck" && notRetried) setNotRetried(undefined);

  const top = useRef<HTMLDivElement>(null);
  const focus = useKeptFocus(top, () => null);

  async function ask(
    command: typeof stop,
    save: () => Promise<number>,
    setFailure: (end: Failure | undefined) => void,
  ) {
    setFailure(undefined);
    await command.send(save, async (end) => {
      if (typeof end === "string" || !end.ok) return setFailure(end);
      // The signal does this too, unless the connection is lost.
      await client.invalidateQueries({ queryKey: runQuery(id).queryKey });
    });
  }

  const stopping = isOpen && stop.progress !== "idle";
  const retrying = status === "stuck" && retry.progress !== "idle";
  const trouble = troubleOf({
    stop: isOpen ? (stop.progress === "slow" ? "slow" : notStopped) : undefined,
    retry: status === "stuck" ? (retry.progress === "slow" ? "slow" : notRetried) : undefined,
  });
  const hydrated = useHydrated();
  const heading = useId();
  return (
    <KeepsPlace>
      <div ref={top} {...focus} className="flex flex-col">
        {/* A stuck run has a Retry of its own, which is for the runner. */}
        <Unread
          onReadAgain={onReadAgain}
          about={status === "stuck" ? "reading the run" : undefined}
        >
          This run could not be read again. What you see may be out of date.
        </Unread>
        <section aria-labelledby={heading}>
          <header className="flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <StageIcon name={status === "merged" ? "merged" : stage} />
              <div className="flex min-w-0 flex-col gap-1">
                <h2 id={heading} className="text-heading wrap-anywhere">
                  {run.feature_id} {run.feature_title}
                </h2>
                <p className="text-small text-muted wrap-anywhere">
                  {run.project_id} · Run {id} · {isOpen ? "going for" : "took"}{" "}
                  <Duration since={run.started_at} until={run.ended_at} now={now} />
                </p>
              </div>
            </div>
            {/* The one place that tells a screen reader of a change of status. */}
            <div role="status" className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <Tag name={status} />{" "}
              <span className="text-control text-body">
                {stopping ? "Stopping it" : retrying ? "Trying again" : <Doing view={view} />}
              </span>
            </div>
            {reason && (status === "stuck" || status === "merged") && (
              <Notice quiet kind={status === "stuck" ? "needs-you" : "information"}>
                <LongText key={reason} text={reason} about="the reason" />
              </Notice>
            )}
            {isOpen && (
              <div className="flex flex-wrap items-center gap-2.5">
                {status === "waiting_answer" && (
                  <Link to="/waiting" className={buttonLook("main")}>
                    Answer the question
                  </Link>
                )}
                {status === "stuck" && (
                  <Button
                    kind="main"
                    busy={!hydrated || retrying}
                    onClick={() => void ask(retry, () => retryRun({ data: { id } }), setNotRetried)}
                  >
                    {retrying ? "Retrying" : "Retry"}
                  </Button>
                )}
                <ConfirmDialog
                  opener={stopping ? "Stopping" : "Stop"}
                  title="Stop this run?"
                  confirm="Stop the run"
                  busy={!hydrated || stopping}
                  onConfirm={() => void ask(stop, () => stopRun({ data: { id } }), setNotStopped)}
                >
                  {run.pr_number === null ? WITHOUT_PULL_REQUEST : WITH_PULL_REQUEST}
                </ConfirmDialog>
              </div>
            )}
          </header>
          {/* Without words it takes no room, and stays for a screen reader to hear the next ones. */}
          <div className={trouble && "pt-4"}>
            <Notice kind={trouble?.isFailure ? "needs-you" : "information"}>
              {trouble?.words}
            </Notice>
          </div>
        </section>
        <Events events={events} now={now} pr={run.pr_number} pullRequests={pullRequests} />
      </div>
    </KeepsPlace>
  );
}

const WITHOUT_PULL_REQUEST =
  "It cannot go on after that. A copy of the work so far is kept on the Mac mini, without what the current stage has not finished.";
const WITH_PULL_REQUEST =
  "It cannot go on after that. Its pull request closes, and the work stays on GitHub.";

/** What the owner has to know of a command that is slow or was not carried out. */
function troubleOf(ends: Record<"stop" | "retry", Failure | "slow" | undefined>) {
  const { stop, retry } = ends;
  if (stop === "slow") {
    const words = "No answer yet. The run stops as soon as the runner is back.";
    return { words, isFailure: false };
  }
  if (stop) return { words: whyNot(stop, STOP), isFailure: true };
  if (retry === "slow") {
    const words = "The runner is at work on it. This takes longer than usual.";
    return { words, isFailure: false };
  }
  return retry && { words: whyNot(retry, RETRY), isFailure: true };
}

type Words = { withdrawn: string; no_reply: string; refused: string };

const STOP: Words = {
  // A Stop is not taken back.
  withdrawn: "The run was not stopped.",
  no_reply:
    "No reply came, so it may be that the run is not stopped. Check the connection, then try again.",
  refused: "Not stopped",
};
const RETRY: Words = {
  withdrawn: "The runner is not answering, so nothing was tried again.",
  no_reply:
    "No reply came, so it may be that the run goes on all the same. Check the connection before you try again.",
  refused: "Not tried again",
};

const whyNot = (end: Failure, words: Words) =>
  typeof end === "string" ? words[end] : `${words.refused}: ${end.reason}`;

const AT_WORK: Record<Stage, string> = {
  build: "Building the feature",
  review: "Reviewing the work",
  fix: "Fixing what was found",
  publish: "Sending the work to GitHub",
  checks: "Waiting for the checks on GitHub",
  merge: "Merging the work",
};

/** What the status means, in a sentence. */
function Doing({ view: { now, run } }: { view: RunView }): ReactNode {
  const name = LOOKS[run.stage].words;
  switch (run.status) {
    case "running":
      return AT_WORK[run.stage];
    case "waiting_answer":
      return `Paused in the ${name} stage until you answer`;
    case "waiting_usage":
      return (
        <>
          The Claude plan is used up. The {name} stage carries on at{" "}
          {run.resume_at !== null && <When at={run.resume_at} now={now} />}
        </>
      );
    case "stuck":
      return `It cannot get past the ${name} stage by itself`;
    case "stopped":
      return `You stopped it in the ${name} stage`;
    case "merged":
      return "The feature is part of the project now";
  }
}

const HALF_A_DAY = 12 * 60 * 60_000;

/** A time, with its day when the time alone could be taken for that of another day. */
function When({ at, now }: { at: number; now: number }) {
  return <Time at={at} day={Math.abs(at - now) > HALF_A_DAY} />;
}

type EventsProps = {
  events: RunEvent[];
  now: number;
  pr: number | null;
  pullRequests: string | null;
};

/** Newest first. */
function Events({ events, now, pr, pullRequests }: EventsProps) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-1 pt-8">
      <h2 id={heading} className="text-reading font-semibold">
        What happened
      </h2>
      <ol>
        {events.toReversed().map((event) => {
          const number = pullRequests === null ? null : pullRequestOf(event, pr);
          return (
            <li key={event.id} className="flex gap-3 border-b border-line py-3.5 last:border-b-0">
              <StageIcon name={ICONS[event.kind] ?? event.stage} />
              <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                <p className="text-small text-muted">
                  <When at={event.at} now={now} />
                </p>
                <p className="max-w-full text-control font-semibold wrap-anywhere">{event.text}</p>
                {event.detail && !COMMIT.test(event.detail) && (
                  <LongText text={event.detail} about={event.text} />
                )}
                {number !== null && (
                  <a href={`${pullRequests}${number}`} className={`mt-1.5 ${buttonLook("other")}`}>
                    Pull request #{number}
                  </a>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** What is not about the work of a stage, but about how the run is doing. */
const ICONS: Partial<Record<EventKind, Status>> = {
  asked: "waiting_answer",
  usage_limit: "waiting_usage",
  stuck: "stuck",
  stopped: "stopped",
  closed: "stopped",
  merged: "merged",
};

/** An event that a stage saves for itself has the number of a commit as its detail. */
const COMMIT = /^[0-9a-f]{40}$/;

/** The number of the pull request that an event is about. `pr` is the run's. */
function pullRequestOf({ kind, stage, text }: RunEvent, pr: number | null): number | null {
  // Stop can find one that the run did not know of.
  if (kind === "closed") return Number(/#(\d+)$/.exec(text)?.[1] ?? 0) || null;
  const isAboutIt =
    kind === "merged" ||
    (kind === "done" && stage === "publish") ||
    (kind === "findings" && (stage === "checks" || stage === "merge"));
  return isAboutIt ? pr : null;
}
