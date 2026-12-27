import { useSyncExternalStore } from "react";

const never = () => () => {};

/** A time of day in the device's own zone, on a 24-hour clock. `at` is in epoch milliseconds. */
export function Time({ at }: { at: number }) {
  // The server cannot know the zone. Until the page has started, its own answer keeps the room, unseen.
  const onDevice = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const date = new Date(at);
  const words = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    ...(!onDevice && { timeZone: "UTC" }),
  });
  return (
    <time
      dateTime={date.toISOString()}
      className={onDevice ? "tabular-nums" : "invisible tabular-nums"}
    >
      {words}
    </time>
  );
}
