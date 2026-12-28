import { createFileRoute } from "@tanstack/react-router";
import { waitingQuery } from "../app/functions/waiting.ts";
import { Waiting } from "../app/screens/Waiting.tsx";

export const Route = createFileRoute("/waiting")({
  staticData: {
    kind: "page",
    title: "Waiting",
    nav: "waiting",
    states: ["ready", "loading", "empty", "failed"],
  },
  loader: async ({ context: { queryClient } }) => void (await queryClient.query(waitingQuery)),
  component: Waiting,
});
