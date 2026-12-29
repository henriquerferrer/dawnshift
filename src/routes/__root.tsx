import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  Scripts,
  useMatches,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AppShell } from "../app/components/AppShell.tsx";
import { runToShowQuery } from "../app/functions/runs.ts";
import { runnerQuery } from "../app/functions/status.ts";
import { waitingQuery } from "../app/functions/waiting.ts";
import { followChanges } from "../app/live.ts";
import { startServiceWorker } from "../app/push.ts";
import { screenOf } from "../app/route-data.ts";
import theme from "../app/theme.css?url";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  // What an address without a route shows. The routes below say this for themselves.
  staticData: { kind: "page", title: "Page not found" },
  // A failure here must not take every screen with it: the shell keeps what it last knew.
  loader: ({ context: { queryClient } }) =>
    Promise.allSettled([queryClient.query(runnerQuery), queryClient.query(waitingQuery)]).then(
      () => {},
    ),
  // Signals keep it up to date from here on.
  staleTime: Number.POSITIVE_INFINITY,
  head: ({ matches }) => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: `${screenOf(matches)?.staticData.title} · Dawnshift` },
    ],
    links: [
      { rel: "stylesheet", href: theme },
      { rel: "icon", type: "image/png", href: "/icon-192.png" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      { rel: "manifest", href: "/manifest.webmanifest" },
    ],
  }),
  component: Root,
});

function Root() {
  const queryClient = useQueryClient();
  const router = useRouter();
  // A device on /pair, the one page without navigation, may not read anything yet.
  const inside = useMatches({ select: (matches) => screenOf(matches)?.staticData.nav !== "none" });
  const { data: runner, isError, refetch } = useQuery({ ...runnerQuery, enabled: inside });
  const waiting = useQuery({ ...waitingQuery, enabled: inside });
  const shownRun = useMatches({
    select: (matches) => {
      const screen = screenOf(matches);
      return screen?.routeId === "/runs/$id" ? screen.params.id : undefined;
    },
  });
  const runToShow = useQuery({ ...runToShowQuery, enabled: shownRun !== undefined });
  const [connected, setConnected] = useState(true);
  useEffect(startServiceWorker, []);
  useEffect(() => {
    if (!inside) return;
    return followChanges(queryClient, (now) => {
      setConnected(now);
      // The queries are read again anyway, but a screen that failed has none to follow.
      const failed = ({ status }: { status: string }) => status === "error";
      if (now && router.state.matches.some(failed)) void router.invalidate({ filter: failed });
    });
  }, [inside, queryClient, router]);
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <AppShell
          reconnecting={!connected}
          runnerSilent={inside && runner?.alive === false}
          onReadRunner={inside && isError ? () => void refetch() : undefined}
          waiting={waiting.data && waiting.data.questions.length + waiting.data.stuck.length}
          onReadWaiting={inside && waiting.isError ? () => void waiting.refetch() : undefined}
          onRunToShow={shownRun !== undefined && shownRun === String(runToShow.data)}
        >
          <Outlet />
        </AppShell>
        <Scripts />
      </body>
    </html>
  );
}
