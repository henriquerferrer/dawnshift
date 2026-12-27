import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { useEffect } from "react";
import { followChanges } from "../app/live.ts";
import theme from "../app/theme.css?url";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Dawnshift" },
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
  useEffect(() => followChanges(queryClient), [queryClient]);
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <Outlet />
        <Scripts />
      </body>
    </html>
  );
}
