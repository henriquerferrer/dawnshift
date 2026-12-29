import { useSyncExternalStore } from "react";

const never = () => () => {};

type Props = {
  /** In epoch milliseconds. */
  at: number;
  /** Whether to show the day too, for a time that may not be today. */
  day?: boolean;
};

/** A time of day in the device's own zone, on a 24-hour clock. */
export function Time({ at, day = false }: Props) {
  // The server cannot know the zone. Until the page has started, its own answer keeps the room, unseen.
  const onDevice = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const date = new Date(at);
  const words = date.toLocaleString("en-GB", {
    ...(day && { day: "numeric", month: "short" }),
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
