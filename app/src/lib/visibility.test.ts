import { strict as assert } from "node:assert";
import { test } from "node:test";
import { whileVisible, subscribeVisible, visibleInterval } from "./visibility.ts";

class Page extends EventTarget {
  hidden = false;
  change(hidden: boolean) {
    this.hidden = hidden;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

test("a hidden start defers polling and redundant visibility events never multiply timers", () => {
  const page = new Page();
  page.hidden = true;
  const actions: string[] = [];
  const stop = whileVisible((resume) => {
    actions.push(resume ? "resume" : "initial");
    return () => actions.push("stop");
  }, page);
  assert.deepEqual(actions, []);
  for (let i = 0; i < 100; i++) {
    page.change(false);
    page.change(false);
    page.change(true);
    page.change(true);
  }
  stop();
  page.change(false);
  assert.deepEqual(actions, Array.from({ length: 100 }, () => ["resume", "stop"]).flat());
});

test("short hides preserve the next tick and long hides catch up at most once", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const page = new Page();
  const calls: number[] = [];
  const stop = visibleInterval(() => calls.push(Date.now()), 1000, page);
  t.mock.timers.tick(400);
  page.change(true);
  t.mock.timers.tick(500);
  page.change(false);
  t.mock.timers.tick(100);
  assert.deepEqual(calls, [1000]);
  page.change(true);
  t.mock.timers.tick(60_000);
  assert.deepEqual(calls, [1000]);
  page.change(false);
  t.mock.timers.tick(1000);
  stop();
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, [1000, 61_000, 62_000]);
});

test("a domain-specific resume check replaces a missed timer rather than double polling", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const page = new Page();
  const calls: string[] = [];
  const stop = visibleInterval(
    () => calls.push("timer"),
    60_000,
    page,
    () => calls.push("check"),
  );
  page.change(true);
  t.mock.timers.tick(300_000);
  page.change(false);
  assert.deepEqual(calls, ["check"]);
  t.mock.timers.tick(60_000);
  assert.deepEqual(calls, ["check", "timer"]);
  stop();
});

test("a late registration cannot outlive a hidden page or replay an older sample", async () => {
  const page = new Page();
  const events: number[] = [];
  const detached: number[] = [];
  const listeners: Array<(n: number) => void> = [];
  let complete = () => {};
  const pending = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const subscription = subscribeVisible<number>(
    async (fn) => {
      const id = listeners.push(fn);
      if (id === 1) await pending;
      return () => detached.push(id);
    },
    (n) => events.push(n),
    (resumed) => events.push(resumed ? 1 : 0),
    (err) => assert.fail(String(err)),
    page,
  );
  listeners[0]?.(3);
  page.change(true);
  listeners[0]?.(4);
  page.change(false);
  await Promise.resolve();
  listeners[1]?.(5);
  complete();
  await subscription.ready;
  subscription.stop();
  listeners[1]?.(6);
  assert.deepEqual(events, [3, 1, 5]);
  assert.deepEqual(detached, [1, 2]);
});

test("each replay is invalidated on hide even if the page is visible again when IPC resolves", async () => {
  const page = new Page();
  const checks: Array<() => boolean> = [];
  const stream = subscribeVisible(
    async () => () => {},
    () => {},
    (_, active) => checks.push(active),
    (err) => assert.fail(String(err)),
    page,
  );
  await stream.ready;
  page.change(true);
  page.change(false);
  await Promise.resolve();
  assert.deepEqual(
    checks.map((active) => active()),
    [false, true],
  );
  stream.stop();
  assert.deepEqual(
    checks.map((active) => active()),
    [false, false],
  );
});

test("the native panel can start without a visible document and still reads the cache if subscription fails", async () => {
  const trace: string[] = [];
  const stream = subscribeVisible(
    async () => {
      throw Error("offline");
    },
    () => {},
    () => trace.push("replay"),
    (err) => trace.push(String(err)),
    null,
  );
  await stream.ready;
  stream.stop();
  assert.deepEqual(trace, ["Error: offline", "replay"]);
});
