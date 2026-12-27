import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AppShell } from "../app/components/AppShell.tsx";
import { runnerQuery } from "../app/functions/status.ts";
import { followChanges } from "../app/live.ts";
import theme from "../app/theme.css?url";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  // What an address without a route shows. The routes below say this for themselves.
  staticData: { kind: "page", title: "Page not found" },
  // A failure here must not take every screen with it: the shell keeps what it last knew.
  loader: ({ context: { queryClient } }) => queryClient.query(runnerQuery).catch(() => {}),
  // Signals keep it up to date from here on.
  staleTime: Number.POSITIVE_INFINITY,
  head: ({ matches }) => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: `${matches.at(-1)?.staticData.title} · Dawnshift` },
    ],
    links: [
      { rel: "stylesheet", href: theme },
      // An empty icon: without one Chrome asks for /favicon.ico and reports the 404 as an error.
      { rel: "icon", href: "data:," },
    ],
  }),
  component: Root,
});

function Root() {
  const queryClient = useQueryClient();
  const { data: runner } = useQuery(runnerQuery);
  const [connected, setConnected] = useState(true);
  useEffect(() => followChanges(queryClient, setConnected), [queryClient]);
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <AppShell reconnecting={!connected} runnerSilent={runner?.alive === false}>
          <Outlet />
        </AppShell>
        <Scripts />
      </body>
    </html>
  );
}
