import type { Query, QueryClient, QueryFilters } from "@tanstack/react-query";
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

/**
 * Keeps what the page shows up to date with the app's signals. `onConnection` hears `false` when
 * the connection is lost and `true` when it is there. Returns a way to stop.
 */
export function followChanges(
  client: QueryClient,
  onConnection: (connected: boolean) => void = () => {},
): () => void {
  let source: EventSource;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    source = new EventSource("/api/events");
    // Whatever changed before the stream opened was signalled to nobody here. A read from before a
    // lost connection may never end, so this starts it over.
    source.onopen = () => {
      onConnection(true);
      refresh(client, {}, { cancelRefetch: true });
    };
    source.onmessage = ({ data }) => {
      const { topic } = JSON.parse(data) as { topic: Topic };
      // An app that was updated while this page stayed open may know topics this page does not.
      const screens = Object.hasOwn(AFFECTED, topic) ? AFFECTED[topic] : undefined;
      if (!screens) return refresh(client);
      for (const screen of screens) refresh(client, { queryKey: [screen] });
    };
    source.onerror = () => {
      onConnection(false);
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

/** Reads that were under way when a signal came, and are done once more when they end. */
const repeating = new WeakSet<Query>();

function refresh(
  client: QueryClient,
  filters: QueryFilters = {},
  { cancelRefetch } = { cancelRefetch: false },
): void {
  const underWay = client.getQueryCache().findAll({ ...filters, fetchStatus: "fetching" });
  // A read that is under way may have missed the change. Starting it over at each signal would show
  // nothing new for as long as signals come faster than it takes, so it ends first.
  void client.invalidateQueries(filters, { cancelRefetch });
  for (const query of underWay) {
    if (repeating.has(query)) continue;
    repeating.add(query);
    const again = () => {
      repeating.delete(query);
      return client.invalidateQueries({ predicate: (other) => other === query });
    };
    void query.fetch().then(again, again);
  }
}
