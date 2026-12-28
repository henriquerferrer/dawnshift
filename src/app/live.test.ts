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
let connection: boolean[];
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
  connection = [];
  stop = followChanges(client, (connected) => connection.push(connected));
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

test("says when the connection is lost, and when it is there again", () => {
  source().open();
  source().fail(0);
  source().open();
  source().fail(2);
  expect(connection).toEqual([true, false, true, false]);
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

test("signals that come faster than a read takes do not hold the page back", async () => {
  let row = 0;
  let started = 0;
  const observer = new QueryObserver(client, {
    queryKey: ["run", 3],
    queryFn: async () => {
      started++;
      const read = row;
      await new Promise((done) => setTimeout(done, 700));
      return read;
    },
  });
  unsubscribe.push(observer.subscribe(() => {}));
  await vi.advanceTimersByTimeAsync(1000);
  const shown = () => observer.getCurrentResult().data ?? -1;
  for (let change = 1; change <= 40; change++) {
    row = change;
    source().signal("run");
    await vi.advanceTimersByTimeAsync(500);
    // A read that was under way when the change came, and the one after it.
    expect(shown()).toBeGreaterThanOrEqual(change - 3);
  }
  await vi.advanceTimersByTimeAsync(1400);
  expect(shown()).toBe(40);
  const reads = started;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(started).toBe(reads);
});

test("a change that comes while a read fails is read after it", async () => {
  let fail = false;
  let row = "old";
  const observer = new QueryObserver(client, {
    queryKey: ["run", 4],
    retry: false,
    queryFn: async () => {
      const [read, failing] = [row, fail];
      await new Promise((done) => setTimeout(done, 100));
      if (failing) throw new Error("no answer");
      return read;
    },
  });
  unsubscribe.push(observer.subscribe(() => {}));
  await vi.advanceTimersByTimeAsync(200);
  fail = true;
  source().signal("run");
  await vi.advanceTimersByTimeAsync(50);
  fail = false;
  row = "new";
  source().signal("run");
  await vi.advanceTimersByTimeAsync(300);
  expect(observer.getCurrentResult().data).toBe("new");
});

test("a read that a lost connection left hanging is started over when the stream opens", async () => {
  let connected = true;
  const observer = new QueryObserver(client, {
    queryKey: ["run", 5],
    queryFn: () => (connected ? Date.now() : new Promise<number>(() => {})),
  });
  unsubscribe.push(observer.subscribe(() => {}));
  await vi.advanceTimersByTimeAsync(0);
  connected = false;
  source().signal("run");
  source().signal("run");
  source().fail(0);
  await vi.advanceTimersByTimeAsync(1000);
  connected = true;
  source().open();
  await vi.advanceTimersByTimeAsync(0);
  expect(observer.getCurrentResult().data).toBe(Date.now());
  // Signals work as before.
  await vi.advanceTimersByTimeAsync(1000);
  source().signal("run");
  await vi.advanceTimersByTimeAsync(0);
  expect(observer.getCurrentResult().data).toBe(Date.now());
});
