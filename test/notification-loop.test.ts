import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotificationLoop } from '../lib/notification-loop';
import type { NotificationLoopOptions } from '../lib/notification-loop';
import type { ResourceChange } from '../lib/ihc-types';
import { delay, flush, until } from './helpers/wait';

const PRESS: ResourceChange[] = [{ resourceId: 2001, value: { type: 'boolean', value: true } }];

type PollResult = ResourceChange[] | null;

/**
 * A loop wired to a scripted long-poll. Counts polls, overlapping polls,
 * dispatches, give-ups and backoff delays.
 */
function harness(poll: (pollNumber: number) => Promise<PollResult>, overrides: Partial<NotificationLoopOptions> = {}) {
  const state = {
    polls: 0, inFlight: 0, maxInFlight: 0, gaveUp: 0, dispatched: [] as ResourceChange[][], sleeps: [] as number[],
  };
  const loop = new NotificationLoop({
    waitForChanges: async () => {
      state.polls += 1;
      state.inFlight += 1;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      try {
        return await poll(state.polls);
      } finally {
        state.inFlight -= 1;
      }
    },
    dispatch: (changes) => state.dispatched.push(changes),
    prepare: async () => true,
    shouldRun: () => true,
    onGiveUp: () => {
      state.gaveUp += 1;
    },
    log: () => undefined,
    error: () => undefined,
    sleep: async (ms) => {
      state.sleeps.push(ms);
    },
    ...overrides,
  });
  return { loop, state };
}

test('only one notification loop runs after repeated reconnects', async () => {
  const { loop, state } = harness(async () => {
    await delay(5); // a long-poll in flight
    return [];
  });

  try {
    void loop.start();
    await until(() => state.polls >= 1, 2000, 'first poll');

    for (let i = 0; i < 3; i++) {
      loop.stop(); // triggerReconnect()
      void loop.start(); // connect() succeeds
      await delay(2);
    }
    void loop.start(); // registerDevice() while running
    await delay(60);

    assert.equal(state.maxInFlight, 1, 'two long-polls never overlap');
    assert.equal(loop.isRunning(), true);
    const polls = state.polls;
    await delay(20);
    assert.ok(state.polls > polls, 'the current loop keeps polling');
  } finally {
    loop.stop();
  }

  await until(() => state.inFlight === 0, 2000, 'last poll to return');
  const stoppedAt = state.polls;
  await delay(20);
  assert.equal(state.polls, stoppedAt, 'nothing polls after stop');
});

test('null results back off and trigger reconnect after maxErrors', async () => {
  let loop!: NotificationLoop;
  const h = harness(async (pollNumber) => {
    await flush();
    if (pollNumber >= 20) loop.stop(); // guard: end the test if it never gives up
    return null;
  });
  loop = h.loop;

  void loop.start();
  await until(() => !loop.isRunning(), 2000, 'loop to end');

  assert.equal(h.state.gaveUp, 1, 'gave up and asked for a reconnect');
  assert.equal(h.state.polls, 5, 'gave up after maxErrors (5) failed polls');
  assert.deepEqual(h.state.sleeps, [2000, 4000, 8000, 10000], 'backs off between failed polls');
});

test('an empty result is normal and resets the error count', async () => {
  const script: PollResult[] = [null, null, [], null, null, [], PRESS];
  let loop!: NotificationLoop;
  const h = harness(async (pollNumber) => {
    await flush();
    if (pollNumber > script.length) loop.stop(); // after the script has played out
    return pollNumber <= script.length ? script[pollNumber - 1] : [];
  });
  loop = h.loop;

  void loop.start();
  await until(() => !loop.isRunning(), 2000, 'loop to end');

  assert.equal(h.state.gaveUp, 0);
  assert.deepEqual(h.state.sleeps, [2000, 4000, 2000, 4000]);
  assert.deepEqual(h.state.dispatched, [PRESS]);
});

test('a reconnect during backoff polls right away and the old loop stays stopped', async () => {
  const wakeOldLoop: Array<() => void> = [];
  let failing = true;
  let loop!: NotificationLoop;
  const h = harness(async (pollNumber) => {
    await flush();
    if (pollNumber >= 50) loop.stop(); // guard: end the test if it never backs off
    return failing ? null : [];
  }, {
    sleep: (ms) => new Promise<void>((resolve) => {
      if (ms === 2000 && wakeOldLoop.length === 0) wakeOldLoop.push(resolve);
      else resolve();
    }),
  });
  loop = h.loop;
  const { state } = h;

  try {
    void loop.start();
    await until(() => wakeOldLoop.length === 1, 2000, 'first backoff');
    assert.equal(state.polls, 1);

    failing = false;
    loop.stop();
    void loop.start();
    await until(() => state.polls >= 2, 2000, 'new loop to poll');

    wakeOldLoop[0]();
    await delay(20);
    assert.equal(state.maxInFlight, 1, 'the old loop did not poll again');
  } finally {
    loop.stop();
  }
  await until(() => state.inFlight === 0);
});
