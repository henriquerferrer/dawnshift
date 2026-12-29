import { useEffect, useState } from "react";

const MINUTE = 60_000;
const LOOK_EVERY = 10_000;

function inWords(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 1) return "less than a minute";
  const hours = Math.floor(minutes / 60);
  if (hours < 1) return `${minutes} min`;
  if (hours < 24) return `${hours} h ${minutes % 60} min`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ${hours % 24} h`;
}

type Props = {
  since: number;
  /** The end, or null for something that still goes on. */
  until: number | null;
  /** The time of the reading that these came with. */
  now: number;
};

/**
 * How long something took, or has been going, which goes on counting. The device adds what has
 * passed since the reading, because its clock can differ from the server's.
 */
export function Duration({ since, until, now }: Props) {
  const [passed, setPassed] = useState(0);
  const counts = until === null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each reading starts the count again
  useEffect(() => {
    setPassed(0);
    if (!counts) return;
    const start = Date.now();
    const timer = setInterval(() => setPassed(Date.now() - start), LOOK_EVERY);
    return () => clearInterval(timer);
  }, [now, counts]);
  return inWords((until ?? now + passed) - since);
}
