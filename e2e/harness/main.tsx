// Pages for the tests of the contract check, with the app's own shell and screen states. The ones up
// to `/long` keep the rules; those after it break the one they are named after.
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "../../src/app/theme.css";
import { AppShell } from "../../src/app/components/AppShell.tsx";
import { Retry, SCREEN_STATES, ScreenFailed } from "../../src/app/components/screen-states.tsx";
import { Button } from "../../src/app/components/ui/Button.tsx";
import { EmptyState } from "../../src/app/components/ui/EmptyState.tsx";

/** The notice of the shell, by the address: `?trouble=reconnecting`, `silent` or `unread`. */
const trouble = new URLSearchParams(location.search).get("trouble");

const root = createRootRoute({
  staticData: { kind: "page", title: "Page not found" },
  component: () => (
    <AppShell
      reconnecting={trouble === "reconnecting"}
      runnerSilent={trouble === "silent"}
      onReadRunner={trouble === "unread" ? () => {} : undefined}
    >
      <Outlet />
    </AppShell>
  ),
});

type Part = () => ReactNode;
type Page = {
  nav?: "waiting" | "runs" | "none";
  /** Shown with the rows. */
  beside?: Part;
  ready?: Part;
  empty?: Part;
  pending?: Part;
  failed?: Part;
};

function page(path: string, { nav = "waiting", beside, ready, empty, pending, failed }: Page) {
  const route = createRoute({
    getParentRoute: () => root,
    path,
    staticData: { kind: "page", title: "A page", nav, states: ["ready"] },
    loader: async (): Promise<string[]> => {
      const response = await fetch("/_serverFn/rows");
      if (!response.ok) throw new Error(`answered ${response.status}`);
      return response.json();
    },
    component: () => {
      // The types know the routes of the app, not these.
      const rows = route.useLoaderData() as unknown as string[];
      if (rows.length === 0) return empty ? empty() : <EmptyState>No runs yet.</EmptyState>;
      if (ready) return ready();
      return (
        <>
          <p>{rows.join()}</p>
          {beside?.()}
        </>
      );
    },
    ...(pending && { pendingComponent: pending }),
    ...(failed && { errorComponent: failed }),
  });
  return route;
}

const RetryNothing = () => (
  <div data-state="failed">
    It failed. <Button>Retry</Button>
  </div>
);

/** A Retry that works, with no word of what failed. */
const OnlyRetry = () => {
  const router = useRouter();
  return (
    <div data-state="failed">
      <Retry onRetry={() => void router.invalidate()} />
    </div>
  );
};

const AROUND_A_BUTTON = (
  <>
    No runs yet. Press <Button>Start a run</Button> to have one.
  </>
);

/** Longer than the window, with controls less high than the bar at the bottom. */
const LONG_LIST = Array.from({ length: 40 }, (_, at) => `Row ${at + 1}`).map((name) => (
  <p key={name}>
    <Button>{name}</Button>
  </p>
));

const routeTree = root.addChildren([
  page("/start", {}),
  page("/empty-start", { ready: () => <EmptyState>Nothing here yet.</EmptyState> }),
  page("/good", {}),
  page("/good-with-a-button", {
    empty: () => <EmptyState action={<Button>Start a run</Button>}>No runs yet.</EmptyState>,
  }),
  page("/no-navigation", { nav: "none" }),
  page("/long", { beside: () => LONG_LIST }),

  page("/two-headings", { beside: () => <h1>Another</h1> }),
  page("/two-mains", { beside: () => <main>Another</main> }),
  page("/wrong-entry", { nav: "runs" }),
  page("/wide", { beside: () => <div style={{ width: 1500 }}>Wide</div> }),
  page("/small-button", { beside: () => <button type="button">Small</button> }),
  page("/cut-off-button", {
    beside: () => (
      <div style={{ overflow: "hidden" }}>
        <div style={{ width: 200, marginLeft: -100 }}>
          <Button>Half of this is gone</Button>
        </div>
      </div>
    ),
  }),
  page("/unnamed-field", { beside: () => <input style={{ height: 48, width: 100 }} /> }),

  page("/only-a-heading", { ready: () => null }),
  page("/empty-without-words", { empty: () => <EmptyState>{null}</EmptyState> }),
  page("/empty-with-only-a-button", {
    empty: () => <EmptyState action={<Button>Start a run</Button>}>{null}</EmptyState>,
  }),
  page("/loading-without-words", { pending: () => null }),
  page("/failed-as-empty", { failed: () => <EmptyState>No runs yet.</EmptyState> }),
  page("/failed-as-empty-in-its-own-words", {
    failed: () => (
      <>
        <ScreenFailed />
        <p>No runs yet.</p>
      </>
    ),
  }),
  page("/failed-as-empty-without-its-button", {
    empty: () => <EmptyState action={<Button>Start a run</Button>}>No runs yet.</EmptyState>,
    failed: () => (
      <>
        <ScreenFailed />
        <p>No runs yet.</p>
      </>
    ),
  }),
  page("/failed-as-empty-around-a-button", {
    empty: () => <EmptyState>{AROUND_A_BUTTON}</EmptyState>,
    failed: () => (
      <>
        <ScreenFailed />
        <p>{AROUND_A_BUTTON}</p>
      </>
    ),
  }),
  page("/failed-with-only-retry", { failed: OnlyRetry }),
  page("/failed-without-retry", { failed: () => <p data-state="failed">It failed.</p> }),
  page("/retry-does-nothing", { failed: RetryNothing }),
]);

createRoot(document.getElementById("root") as HTMLElement).render(
  <RouterProvider router={createRouter({ routeTree, ...SCREEN_STATES })} />,
);
