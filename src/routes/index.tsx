import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { latestAnswerQuery, runnerQuery } from "../app/functions/status.ts";

export const Route = createFileRoute("/")({
  loader: ({ context: { queryClient } }) =>
    Promise.all([queryClient.query(runnerQuery), queryClient.query(latestAnswerQuery)]),
  component: Home,
});

/** Stands in until the product's screens exist: says how the runner is and what it did last. */
function Home() {
  const { data: runner } = useSuspenseQuery(runnerQuery);
  const { data: latest } = useSuspenseQuery(latestAnswerQuery);
  return (
    <main>
      <h1>Dawnshift</h1>
      {!runner.alive && <p role="status">The runner is not answering.</p>}
      {latest && (
        <p>
          Last command: {latest.kind},{" "}
          {latest.refused === null ? "done" : `refused: ${latest.refused}`}
        </p>
      )}
    </main>
  );
}
