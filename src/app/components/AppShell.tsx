import { Link, useMatches } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { type Entry, PROJECT, screenOf } from "../route-data.ts";
import { Icon } from "./Icon.tsx";
import { Retry } from "./screen-states.tsx";
import { Notice } from "./ui/Notice.tsx";

const RUN = "M6 4l10 6-10 6z";
const INBOX = "M3 11l2.5-6h9L17 11v4.5H3zM3 11h4l1 2h4l1-2h4";
const FOLDER = "M3 5.5h5l1.5 2H17v8H3z";

type Props = {
  /** The app cannot be reached, and the page keeps trying. */
  reconnecting: boolean;
  runnerSilent: boolean;
  /** Given when it could not be read whether the runner is silent. Reads it again. */
  onReadRunner?: (() => void) | undefined;
  /** How many things need the owner, as far as it is known. */
  waiting?: number | undefined;
  /** Given when what needs the owner could not be read. Reads it again. */
  onReadWaiting?: (() => void) | undefined;
  /** The screen is the run that Runs leads to, so Runs adds no step to go Back through. */
  onRunToShow?: boolean;
  /** The screen. Its title and its place in the navigation come from its route's `staticData`. */
  children: ReactNode;
};

/** What every screen shares: the heading, the navigation, and word of a lost connection. */
export function AppShell({
  reconnecting,
  runnerSilent,
  onReadRunner,
  waiting = 0,
  onReadWaiting,
  onRunToShow = false,
  children,
}: Props) {
  const screen = useMatches({ select: screenOf });
  const { title, nav } = screen?.staticData ?? {};
  // A screen that failed says so itself, with its own Retry.
  const unread = screen?.status !== "error" && onReadWaiting;
  // Without a connection, what the page knows of the runner is old.
  const trouble = reconnecting
    ? "Reconnecting. What you see may be out of date."
    : unread
      ? "What waits for you could not be read."
      : onReadRunner
        ? "Whether the runner is answering could not be read."
        : runnerSilent && "The runner is not answering. Nothing moves until it is back.";
  const readAgain = !reconnecting && (unread || onReadRunner);
  return (
    <div className={nav === "none" ? "" : "wide:pl-sidebar"}>
      {nav !== "none" && <Navigation current={nav} waiting={waiting} onRunToShow={onRunToShow} />}
      <main
        className={`mx-auto max-w-column px-gutter pt-5 wide:px-gutter-wide wide:pt-8 ${
          nav === "none" ? "pb-10" : "pb-bar"
        }`}
      >
        <h1 tabIndex={-1} className="text-title">
          {title}
        </h1>
        {/* It stays in sight on a long page. */}
        <div className="sticky top-2 z-10 mt-4">
          <Notice
            action={
              readAgain && (
                <Retry
                  onRetry={readAgain}
                  about={`reading ${unread ? "what waits for you" : "whether the runner answers"}`}
                />
              )
            }
          >
            {trouble}
          </Notice>
        </div>
        <div className="mt-4 mb-6">{children}</div>
        <ScreenStatus status={screen?.status} />
      </main>
    </div>
  );
}

/** Tells a screen reader what became of a screen, from a place that stays when the screen goes. */
function ScreenStatus({ status }: { status: string | undefined }) {
  return (
    <p role="status" className="sr-only">
      {status === "pending" && "Loading"}
      {status === "error" && "This screen could not be loaded"}
    </p>
  );
}

type NavigationProps = { current: Entry | undefined; waiting: number; onRunToShow: boolean };

function Navigation({ current, waiting, onRunToShow }: NavigationProps) {
  const entry = (name: Entry, words: string, icon: string, count = 0) => ({
    // The router marks a link by its address; this goes by what the screen says of itself.
    "aria-current": name === current ? ("page" as const) : undefined,
    activeOptions: { exact: true },
    className: `flex flex-1 flex-col items-center justify-center gap-1 text-small wide:min-h-control wide:flex-none wide:flex-row wide:justify-start wide:gap-2.5 wide:rounded-control wide:px-3 wide:text-control ${
      name === current
        ? "font-semibold text-ink wide:bg-line"
        : "font-medium text-muted hover:text-ink"
    }`,
    children: (
      <>
        <Icon strokes={icon} />
        <span className="flex items-center gap-1.5 wide:flex-1 wide:justify-between">
          {/* The space keeps a screen reader from saying the two as one word. */}
          {words}{" "}
          {count > 0 && (
            <span className="min-w-5 rounded-tag bg-ink px-1 text-center text-small font-semibold text-white tabular-nums">
              {count}
            </span>
          )}
        </span>
      </>
    ),
  });
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-20 flex h-bar border-t border-line bg-white wide:inset-y-0 wide:right-auto wide:h-auto wide:w-sidebar wide:flex-col wide:gap-1 wide:border-t-0 wide:border-r wide:bg-panel wide:px-3 wide:py-5"
    >
      <p className="hidden px-3 pb-4 text-reading font-semibold wide:block">Dawnshift</p>
      <Link to="/waiting" {...entry("waiting", "Waiting", INBOX, waiting)} />
      <Link to="/runs" replace={onRunToShow} {...entry("runs", "Runs", RUN)} />
      {/* On the project already, it would add a step to go back through that changes nothing. */}
      <Link {...PROJECT} replace={current === "project"} {...entry("project", "Project", FOLDER)} />
    </nav>
  );
}
