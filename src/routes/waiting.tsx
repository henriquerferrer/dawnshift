import { createFileRoute } from "@tanstack/react-router";
import { EmptyState } from "../app/components/ui/EmptyState.tsx";

export const Route = createFileRoute("/waiting")({
  staticData: { kind: "page", title: "Waiting", nav: "waiting", states: ["empty"] },
  component: () => <EmptyState>Nothing needs you right now.</EmptyState>,
});
