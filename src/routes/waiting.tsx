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
  // A failure takes the screen away, and what was typed with it. So the list is read on the way in,
  // and not once the screen is there: from then on signals do that, and the shell says if it fails.
  shouldReload: ({ cause }) => cause === "enter",
  gcTime: 0,
  component: Waiting,
});
