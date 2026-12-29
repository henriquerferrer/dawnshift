import { useEffect, useState } from "react";

const MINUTE = 60_000;
const LOOK_EVERY = 10_000;

const count = (value: number, unit: string) => `${value} ${unit}${value === 1 ? "" : "s"} ago`;

function ago(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 1) return "less than a minute ago";
  if (minutes < 60) return count(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? count(hours, "hour") : count(Math.floor(hours / 24), "day");
}

/**
 * How long ago `since` was, which goes on counting. `now` is the time of the reading that it came
 * with: the device adds what has passed since, because its clock can differ from the server's.
 */
export function Age({ since, now }: { since: number; now: number }) {
  const [passed, setPassed] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each reading starts the count again
  useEffect(() => {
    const start = Date.now();
    setPassed(0);
    const timer = setInterval(() => setPassed(Date.now() - start), LOOK_EVERY);
    return () => clearInterval(timer);
  }, [now]);
  return ago(now - since + passed);
}
