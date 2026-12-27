import { createFileRoute } from "@tanstack/react-router";
import { PairForm } from "../app/auth/PairForm.tsx";

export const Route = createFileRoute("/pair")({
  staticData: { kind: "page", title: "Pair this device", nav: "none", states: ["ready"] },
  validateSearch: ({ to }: Record<string, unknown>): { to?: string } =>
    typeof to === "string" ? { to } : {},
  component: Pair,
});

function Pair() {
  return <PairForm to={Route.useSearch().to} />;
}
