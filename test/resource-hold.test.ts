import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResourceHolds } from '../lib/resource-hold';
import { flush } from './helpers/wait';

/** Holds against a controller that answers the writes with `answers` (then true). */
function setup(answers: boolean[] = []) {
  const writes: boolean[] = [];
  const sleeps: number[] = [];
  const holds = new ResourceHolds({
    write: async (_resourceId, on) => {
      writes.push(on);
      return answers.shift() ?? true;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { holds, writes, sleeps };
}

test('a hold presses, waits and releases', async () => {
  const { holds, writes, sleeps } = setup();
  await holds.hold(1, 1500);
  assert.deepEqual(writes, [true, false]);
  assert.deepEqual(sleeps, [1500]);
});

test('a release the controller does not take is tried again', async () => {
  const { holds, writes } = setup([true, false, false, true]);
  await holds.hold(1, 100);
  assert.deepEqual(writes, [true, false, false, false]);
});

test('a hold that cannot be released fails, so the flow shows it', async () => {
  const { holds, writes } = setup([true, false, false, false, false, false]);
  await assert.rejects(holds.hold(1, 100), /could not be released/);
  assert.equal(writes.length, 6, 'five attempts to release');
});

test('a press without a confirmation is released until the controller takes it, and fails', async () => {
  // The answer can be lost after the controller took the press
  const { holds, writes } = setup([false, false, false, true]);
  await assert.rejects(holds.hold(1, 100), /did not accept/);
  assert.deepEqual(writes, [true, false, false, false]);
});

test('a resource that takes neither press nor release is reported as a press that was not accepted', async () => {
  const { holds, writes } = setup([false, false, false, false, false, false]);
  await assert.rejects(holds.hold(1, 100), /did not accept the press.*release/);
  assert.equal(writes.length, 6);
});

test('a resource that is already held is refused, and can be held again afterwards', async () => {
  let wake!: () => void;
  const writes: boolean[] = [];
  const holds = new ResourceHolds({
    write: async (_resourceId, on) => writes.push(on) > 0,
    sleep: () => new Promise((resolve) => {
      wake = resolve;
    }),
  });
  const first = holds.hold(1, 1000);
  await flush();
  await assert.rejects(holds.hold(1, 1000), /already/);
  wake();
  await first;
  const second = holds.hold(1, 1000);
  await flush();
  wake();
  await second;
  assert.deepEqual(writes, [true, false, true, false]);
});

test('releaseAll releases what is held when the app stops', async () => {
  const writes: Array<[number, boolean]> = [];
  const holds = new ResourceHolds({
    write: async (resourceId, on) => writes.push([resourceId, on]) > 0,
    sleep: () => new Promise(() => undefined),
  });
  holds.hold(7, 1000).catch(() => undefined);
  await flush();
  await holds.releaseAll();
  assert.deepEqual(writes, [[7, true], [7, false]]);
});
