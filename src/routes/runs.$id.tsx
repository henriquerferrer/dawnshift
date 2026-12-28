import { createFileRoute } from "@tanstack/react-router";
import { EmptyState } from "../app/components/ui/EmptyState.tsx";

export const Route = createFileRoute("/runs/$id")({
  staticData: { kind: "page", title: "Run", nav: "runs", states: ["empty"], sample: "/runs/1" },
  component: () => <EmptyState>There is nothing to show for this run yet.</EmptyState>,
});
