import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { SCREEN_STATES } from "./app/components/screen-states.tsx";
import { routeTree } from "./routeTree.gen.ts";

export function getRouter() {
  const queryClient = new QueryClient();
  const router = createRouter({
    routeTree,
    scrollRestoration: true,
    context: { queryClient },
    ...SCREEN_STATES,
  });
  setupRouterSsrQueryIntegration({ router, queryClient });
  return router;
}
