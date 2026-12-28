import { createFileRoute } from "@tanstack/react-router";
import { EmptyState } from "../app/components/ui/EmptyState.tsx";

export const Route = createFileRoute("/projects/$id")({
  staticData: {
    kind: "page",
    title: "Project",
    nav: "project",
    states: ["empty"],
    sample: "/projects/1",
  },
  component: () => <EmptyState>There is nothing to show for this project yet.</EmptyState>,
});
