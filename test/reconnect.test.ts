import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotificationLoop } from '../lib/notification-loop';
import type { NotificationLoopOptions } from '../lib/notification-loop';
import type { IhcApi } from '../lib/ihc-api';
import type { ResourceChange } from '../lib/ihc-types';
import { BUTTON, CREDENTIALS, connectedApi } from './helpers/setup';
import { delay, until } from './helpers/wait';

const PRESS: ResourceChange[] = [{ resourceId: BUTTON, value: { type: 'boolean', value: true } }];

const SOAP_FAULT = '<SOAP-ENV:Fault><faultcode>SOAP-ENV:Server</faultcode><faultstring>Internal error</faultstring></SOAP-ENV:Fault>';

/** The notification loop as the app wires it, on a real IhcApi. */
function appLoop(api: IhcApi, overrides: Partial<NotificationLoopOptions> = {}) {
  const dispatched: ResourceChange[][] = [];
  const loop = new NotificationLoop({
    waitForChanges: () => api.waitForChanges(1),
    dispatch: (changes) => dispatched.push(changes),
    prepare: () => api.enableNotifications([BUTTON]),
    shouldRun: () => true,
    onGiveUp: () => undefined,
    log: () => undefined,
    error: () => undefined,
    ...overrides,
  });
  return { loop, dispatched };
}

test('the first button press after a reconnect is delivered when the old long-poll re-authenticates', async () => {
  const { fake, api } = await connectedApi({ maxWaitMs: 400 });
  const { loop, dispatched } = appLoop(api);
  const polledOn = (session: string) => () => fake.calls.some(
    (call) => call.action === 'waitForResourceValueChanges' && call.session === session,
  );

  try {
    // 1. The loop is long-polling on session 1
    loop.start();
    await until(polledOn('fake-session-1'), 2000, 'long-poll on session 1');

    // 2. The app reconnects (triggerReconnect + connect): stop, log in again (session 2), start.
    //    The new loop waits for the old loop's long-poll, still in flight on session 1.
    loop.stop();
    api.configure({ url: 'http://10.0.0.1', ...CREDENTIALS });
    assert.equal(await api.authenticate(), true);
    loop.start();

    // 3. The controller drops session 1: the old long-poll fails and re-authenticates (session 3)
    fake.expireSession('fake-session-1');
    await until(polledOn('fake-session-3'), 2000, 'long-poll on session 3');

    // 4. The first press after the reconnect reaches the current loop
    fake.setValue(BUTTON, { type: 'boolean', value: true });
    await until(() => dispatched.length > 0, 1500, 'the press to be dispatched');
    await delay(20);
    assert.deepEqual(dispatched, [PRESS], 'dispatched exactly once');
  } finally {
    loop.stop();
    fake.close();
    await delay(20);
  }
});

test('a long-poll that keeps answering a SOAP fault with HTTP 200 backs off instead of logging in again at once', async () => {
  const { fake, api } = await connectedApi();
  fake.answerNext('waitForResourceValueChanges', SOAP_FAULT, 1000);
  const sleeps: number[] = [];
  let polls = 0;
  let gaveUp = 0;
  const { loop } = appLoop(api, {
    waitForChanges: () => {
      polls += 1;
      if (polls > 50) loop.stop(); // guard: end the test if it never backs off
      return api.waitForChanges(1);
    },
    onGiveUp: () => {
      gaveUp += 1;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });

  loop.start();
  await until(() => !loop.isRunning(), 2000, 'loop to end');

  assert.equal(gaveUp, 1, 'gave up and asked for a reconnect');
  assert.equal(polls, 6, 'one immediate poll again after the first re-auth, then maxErrors (5) failed polls');
  assert.deepEqual(sleeps, [2000, 4000, 8000, 10000], 'backed off between failed polls');
  assert.equal(fake.count('authenticate'), 7, 'initial login + one re-auth per failed poll, not a login storm');
});
