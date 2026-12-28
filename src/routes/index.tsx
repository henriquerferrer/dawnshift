import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  // What an owner who opens this address gets to see: the Waiting screen.
  staticData: { kind: "page", title: "Waiting", nav: "waiting", states: ["ready", "empty"] },
  beforeLoad: () => {
    throw redirect({ to: "/waiting", replace: true });
  },
});
