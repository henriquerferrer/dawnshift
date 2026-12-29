import { createFileRoute, redirect } from "@tanstack/react-router";
import { EmptyState } from "../app/components/ui/EmptyState.tsx";
import { getProjectId } from "../app/functions/projects.ts";

/** Where the navigation leads: on to the project that is set up. */
export const Route = createFileRoute("/projects/")({
  staticData: {
    kind: "page",
    title: "Project",
    nav: "project",
    states: ["ready", "loading", "empty", "failed"],
  },
  loader: async () => {
    const id = await getProjectId();
    if (id !== null) throw redirect({ to: "/projects/$id", params: { id }, replace: true });
  },
  gcTime: 0,
  component: () => <EmptyState>No project is set up yet.</EmptyState>,
});
