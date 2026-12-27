import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import theme from "../app/theme.css?url";

export const Route = createRootRoute({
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
