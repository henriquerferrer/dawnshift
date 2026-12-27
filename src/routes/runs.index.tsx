import { createFileRoute } from "@tanstack/react-router";
import { EmptyState } from "../app/components/ui/EmptyState.tsx";

export const Route = createFileRoute("/runs/")({
  staticData: { kind: "page", title: "Runs", nav: "runs", states: ["empty"] },
  component: () => <EmptyState>No runs yet.</EmptyState>,
});
