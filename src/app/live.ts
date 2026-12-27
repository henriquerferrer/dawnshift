import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import type { Topic } from "../core/contract.ts";

/** The first part of a query's key: the screen, or the part of one, that shows the data. */
export type Screen = "alerts" | "command" | "project" | "run" | "runner" | "waiting";

declare module "@tanstack/react-query" {
  interface Register {
    queryKey: readonly [Screen, ...unknown[]];
  }
}

/** What to read again after a signal. */
const AFFECTED: Record<Topic, readonly Screen[]> = {
  project: ["project"],
  run: ["run", "project", "waiting"],
  question: ["waiting"],
  command: ["command"],
  alerts: ["alerts"],
  runner: ["runner"],
};

const PAUSE = 2000;

/** Keeps what the page shows up to date with the app's signals. Returns a way to stop. */
export function followChanges(client: QueryClient): () => void {
  let source: EventSource;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    source = new EventSource("/api/events");
    // Whatever changed before the stream opened was signalled to nobody here.
    source.onopen = () => refresh(client);
    source.onmessage = ({ data }) => {
      const { topic } = JSON.parse(data) as { topic: Topic };
      // An app that was updated while this page stayed open may know topics this page does not.
      const screens = Object.hasOwn(AFFECTED, topic) ? AFFECTED[topic] : undefined;
      if (!screens) return refresh(client);
      for (const screen of screens) refresh(client, { queryKey: [screen] });
    };
    source.onerror = () => {
      // The browser tries again by itself after a lost connection, but not after a reply such as 502.
      if (source.readyState === EventSource.CLOSED) retry = setTimeout(open, PAUSE);
    };
  };
  open();
  return () => {
    clearTimeout(retry);
    source.close();
  };
}

function refresh(client: QueryClient, filters: QueryFilters = {}): void {
  // Query does not start a first read over, and one that is under way may have missed the change.
  const underWay = client
    .getQueryCache()
    .findAll({ ...filters, fetchStatus: "fetching" })
    .filter(({ state }) => state.data === undefined);
  void client.invalidateQueries(filters);
  for (const query of underWay) {
    const again = () => client.invalidateQueries({ predicate: (other) => other === query });
    void query.fetch().then(again, () => {});
  }
}
