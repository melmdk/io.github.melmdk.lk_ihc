import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReconnectScheduler } from '../lib/reconnect-scheduler';
import type { TimerHandle } from '../lib/reconnect-scheduler';
import { flush } from './helpers/wait';

type TimerCallback = () => void;

/** Interval timers the test fires by hand; `live` holds the ones not cleared. */
function fakeTimers() {
  const live = new Map<number, TimerCallback>();
  let nextId = 1;
  return {
    live,
    setInterval: (callback: TimerCallback): TimerHandle => {
      const id = nextId++;
      live.set(id, callback);
      return id;
    },
    clearInterval: (handle: TimerHandle): void => {
      live.delete(handle as number);
    },
    /** Fire every live interval once. */
    tick: (): void => {
      for (const callback of [...live.values()]) callback();
    },
  };
}

/** A scheduler whose connect attempts wait until the test answers them. */
function harness() {
  const timers = fakeTimers();
  const attempts: Array<(connected: boolean) => void> = [];
  const errors: unknown[][] = [];
  const scheduler = new ReconnectScheduler({
    connect: () => new Promise<boolean>((resolve) => {
      attempts.push(resolve);
    }),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    log: () => undefined,
    error: (...args: unknown[]) => errors.push(args),
    intervalMs: 30000,
  });
  /** Answer the latest attempt and let the scheduler react. */
  const answer = async (connected: boolean): Promise<void> => {
    attempts[attempts.length - 1](connected);
    await flush();
  };
  return {
    scheduler, timers, attempts, errors, answer,
  };
}

test('two reconnect triggers at once start one connect attempt', async () => {
  const { scheduler, attempts } = harness();

  // The batch poll and the health check, released by the same failed re-auth
  assert.equal(scheduler.start(), true);
  assert.equal(scheduler.start(), false, 'already reconnecting');
  await flush();

  assert.equal(attempts.length, 1);
  assert.equal(scheduler.isActive(), true);
});

test('repeated failed attempts leave exactly one live retry interval', async () => {
  const {
    scheduler, timers, attempts, answer,
  } = harness();

  scheduler.start();
  scheduler.start();
  await flush();
  for (const resolve of attempts) resolve(false);
  await flush();
  assert.equal(timers.live.size, 1, 'one retry interval after the first attempt fails');

  for (let i = 0; i < 3; i++) {
    timers.tick();
    await flush();
    await answer(false);
    assert.equal(timers.live.size, 1, `still one retry interval after failed retry ${i + 1}`);
  }
  assert.equal(attempts.length, 4, 'the first attempt + one per tick');
});

test('a successful attempt clears the retry interval', async () => {
  const {
    scheduler, timers, attempts, answer,
  } = harness();

  scheduler.start();
  await flush();
  await answer(false);
  assert.equal(timers.live.size, 1);

  timers.tick();
  await flush();
  await answer(true);
  assert.equal(timers.live.size, 0, 'no retry interval left');
  assert.equal(scheduler.isActive(), false);

  timers.tick();
  await flush();
  assert.equal(attempts.length, 2, 'no attempt after connecting');

  assert.equal(scheduler.start(), true, 'a later loss can reconnect again');
});

test('stop() leaves nothing running, even with an attempt in flight', async () => {
  const {
    scheduler, timers, attempts, answer,
  } = harness();

  scheduler.start();
  await flush();
  scheduler.stop();
  await answer(false);
  assert.equal(timers.live.size, 0, 'an attempt that fails after stop() schedules no retries');
  assert.equal(scheduler.isActive(), false);

  scheduler.start();
  await flush();
  await answer(false);
  assert.equal(timers.live.size, 1);
  scheduler.stop();
  assert.equal(timers.live.size, 0, 'stop() clears the retry interval');
  timers.tick();
  await flush();
  assert.equal(attempts.length, 2, 'no attempt after stop()');
});

test('a retry tick does not start a second attempt while one is still running', async () => {
  const {
    scheduler, timers, attempts, answer,
  } = harness();

  scheduler.start();
  await flush();
  await answer(false);

  timers.tick();
  await flush();
  assert.equal(attempts.length, 2);
  timers.tick(); // the retry is slow: the controller takes its time to answer
  await flush();
  assert.equal(attempts.length, 2, 'the slow attempt is not overlapped');

  await answer(false);
  timers.tick();
  await flush();
  assert.equal(attempts.length, 3, 'the next tick after it retries');
});

test('a connect attempt that throws counts as failed and is retried', async () => {
  const timers = fakeTimers();
  let attempts = 0;
  const errors: unknown[][] = [];
  const scheduler = new ReconnectScheduler({
    connect: async () => {
      attempts += 1;
      throw new Error('boom');
    },
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    log: () => undefined,
    error: (...args: unknown[]) => errors.push(args),
  });

  scheduler.start();
  await flush();
  assert.equal(timers.live.size, 1, 'retries are scheduled');
  assert.equal(errors.length, 1, 'the error is logged');
  timers.tick();
  await flush();
  assert.equal(attempts, 2);
  assert.equal(timers.live.size, 1);
  scheduler.stop();
});
