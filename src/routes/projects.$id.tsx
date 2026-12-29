import { createFileRoute } from "@tanstack/react-router";
import { projectQuery } from "../app/functions/projects.ts";
import { Project } from "../app/screens/Project.tsx";

export const Route = createFileRoute("/projects/$id")({
  staticData: {
    kind: "page",
    title: "Project",
    nav: "project",
    states: ["ready", "loading", "empty", "failed"],
    sample: "/projects/caduceus",
  },
  loader: async ({ context: { queryClient }, params: { id } }) =>
    void (await queryClient.query(projectQuery(id))),
  // As on Waiting: a read that fails must not take the screen away while a run is being started.
  shouldReload: ({ cause }) => cause === "enter",
  gcTime: 0,
  component: function ProjectPage() {
    const { id } = Route.useParams();
    return <Project key={id} id={id} />;
  },
});
