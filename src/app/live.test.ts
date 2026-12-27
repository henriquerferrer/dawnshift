import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { followChanges } from "./live.ts";

/** Stands in for the browser's EventSource, which Node does not have. */
class Source {
  static readonly CLOSED = 2;
  static all: Source[] = [];
  readyState = 0;
  onopen: (() => void) | undefined;
  onmessage: ((event: { data: string }) => void) | undefined;
  onerror: (() => void) | undefined;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    Source.all.push(this);
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  signal(topic: string): void {
    this.onmessage?.({ data: JSON.stringify({ topic, id: "1" }) });
  }
  fail(readyState: 0 | 2): void {
    this.readyState = readyState;
    this.onerror?.();
  }
  close(): void {
    this.readyState = Source.CLOSED;
  }
}

const SCREENS = ["alerts", "command", "project", "run", "runner", "waiting"] as const;
let client: QueryClient;
let stop: () => void;
let reads: string[];
let unsubscribe: (() => void)[];

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", Source);
  Source.all = [];
  client = new QueryClient();
  reads = [];
  unsubscribe = SCREENS.map((screen) =>
    new QueryObserver(client, {
      queryKey: [screen, 1],
      queryFn: () => {
        reads.push(screen);
        return screen;
      },
    }).subscribe(() => {}),
  );
  await vi.advanceTimersByTimeAsync(0);
  reads = [];
  stop = followChanges(client);
});

afterEach(() => {
  stop();
  for (const end of unsubscribe) end();
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const source = () => Source.all.at(-1) as Source;

async function readAgain(): Promise<string[]> {
  await vi.advanceTimersByTimeAsync(0);
  return reads.splice(0).toSorted();
}

test("reads everything again each time the stream opens, the first time included", async () => {
  expect(source().url).toBe("/api/events");
  expect(await readAgain()).toEqual([]);
  source().open();
  expect(await readAgain()).toEqual([...SCREENS]);
  source().fail(0);
  expect(await readAgain()).toEqual([]);
  source().open();
  expect(await readAgain()).toEqual([...SCREENS]);
  expect(Source.all).toHaveLength(1);
});

test.each([
  ["project", ["project"]],
  ["run", ["project", "run", "waiting"]],
  ["question", ["waiting"]],
  ["command", ["command"]],
  ["alerts", ["alerts"]],
  ["runner", ["runner"]],
  ["a topic of a newer version", [...SCREENS]],
])("a signal about %s reads %j again", async (topic, screens) => {
  source().signal(topic);
  expect(await readAgain()).toEqual(screens);
});

test("makes a new stream, after a pause, when the browser has given up", async () => {
  for (let round = 1; round <= 3; round++) {
    source().fail(2);
    expect(Source.all).toHaveLength(round);
    await vi.advanceTimersByTimeAsync(5000);
    expect(Source.all).toHaveLength(round + 1);
  }
  source().open();
  expect(await readAgain()).toEqual([...SCREENS]);
});

test("after it is stopped nothing happens any more", async () => {
  source().fail(2);
  stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(Source.all).toHaveLength(1);
  expect(source().readyState).toBe(Source.CLOSED);
});

test("a first read under way when the signal comes is done again", async () => {
  let row = "old";
  const observer = new QueryObserver(client, {
    queryKey: ["run", 2],
    queryFn: async () => {
      const read = row;
      await new Promise((done) => setTimeout(done, 100));
      return read;
    },
  });
  unsubscribe.push(observer.subscribe(() => {}));
  row = "new";
  source().signal("run");
  await vi.advanceTimersByTimeAsync(300);
  expect(observer.getCurrentResult().data).toBe("new");
});
