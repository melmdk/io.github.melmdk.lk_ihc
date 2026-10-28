import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IhcApi } from '../lib/ihc-api';
import { NotificationLoop } from '../lib/notification-loop';
import type { NotificationLoopOptions } from '../lib/notification-loop';
import type { IhcValue, ResourceChange } from '../lib/ihc-types';
import type { IhcTransport, IhcTransportResponse } from '../lib/ihc-transport';
import {
  BUTTON, CREDENTIALS, RELAY, connectedApi, fakeController,
} from './helpers/setup';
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

// A re-auth that is not a session loss (here a command timeout) can happen while the
// loop's long-poll is held on the old session. Whatever that long-poll brings back must
// reach the devices: it may hold the only copy of a press. (0.9.6 briefly dropped such
// answers to avoid a possible repeat and lost presses this way; see plans/archive/003.)

const ON: IhcValue = { type: 'boolean', value: true };
const OFF: IhcValue = { type: 'boolean', value: false };

/** Every dispatched value, in order. */
const values = (dispatched: ResourceChange[][]): IhcValue[] => dispatched.flat().map((change) => change.value);

/**
 * A logged-in IhcApi whose long-polls on session 1 are held while `control.hold` is set,
 * until the test forwards them to the controller or answers them itself.
 */
async function heldOldSessionPolls() {
  const fake = fakeController({ maxWaitMs: 400 });
  const held: Array<{ forward: () => void; respond: (response: IhcTransportResponse) => void }> = [];
  const control = { hold: false };
  const transport: IhcTransport = (request) => {
    const onOldSession = String(request.headers.Cookie ?? '').includes('fake-session-1');
    if (!control.hold || !onOldSession || request.headers.SOAPAction !== 'waitForResourceValueChanges') {
      return fake.transport(request);
    }
    return new Promise((resolve) => {
      held.push({ forward: () => resolve(fake.transport(request)), respond: resolve });
    });
  };
  const api = new IhcApi({ transport });
  api.configure({ url: 'http://10.0.0.1', ...CREDENTIALS });
  assert.equal(await api.authenticate(), true);
  return {
    fake, api, held, control,
  };
}

/** A command times out: the app logs in again (session 2) and re-subscribes. */
async function reauthAfterCommandTimeout(fake: ReturnType<typeof fakeController>, api: IhcApi): Promise<void> {
  fake.failNext('setResourceValue', 'timeout');
  assert.equal(await api.setResourceValue(RELAY, ON), true);
  assert.equal(fake.latestSession, 'fake-session-2');
}

test('a long-poll held across a re-auth that is retried on the new session after a 503 delivers the press and the release', async () => {
  const {
    fake, api, held, control,
  } = await heldOldSessionPolls();
  const { loop, dispatched } = appLoop(api);
  control.hold = true;
  try {
    loop.start();
    await until(() => held.length === 1, 2000, 'long-poll held on session 1');
    await reauthAfterCommandTimeout(fake, api);

    // A quick tap after the re-auth: both sessions queue it
    fake.setValue(BUTTON, ON);
    fake.setValue(BUTTON, OFF);

    // The held long-poll gets a 503; request() retries it with the current cookie (session 2)
    control.hold = false;
    held[0].respond({
      statusCode: 503, statusMessage: 'Service Unavailable', setCookies: [], body: '',
    });
    await until(() => values(dispatched).length >= 2, 2000, 'press and release');
    await delay(50);
    assert.deepEqual(values(dispatched), [ON, OFF]);
  } finally {
    loop.stop();
    fake.close();
    await delay(20);
  }
});

test('a press only the old session saw, answered after the re-auth, is delivered', async () => {
  const {
    fake, api, held, control,
  } = await heldOldSessionPolls();
  const { loop, dispatched } = appLoop(api);
  control.hold = true;
  try {
    loop.start();
    await until(() => held.length === 1, 2000, 'long-poll held on session 1');
    fake.setValue(BUTTON, ON); // only session 1 exists
    await reauthAfterCommandTimeout(fake, api);

    control.hold = false;
    held[0].forward(); // session 1 answers the press
    await until(() => values(dispatched).length === 1, 2000, 'the press');
    fake.setValue(BUTTON, OFF); // session 2 has the release
    await until(() => values(dispatched).length === 2, 2000, 'the release');
    await delay(50);
    assert.deepEqual(values(dispatched), [ON, OFF]);
  } finally {
    loop.stop();
    fake.close();
    await delay(20);
  }
});

test('a press before the re-auth and its release after it, answered late by the old session, is one press', async () => {
  const {
    fake, api, held, control,
  } = await heldOldSessionPolls();
  const { loop, dispatched } = appLoop(api);
  control.hold = true;
  try {
    loop.start();
    await until(() => held.length === 1, 2000, 'long-poll held on session 1');
    fake.setValue(BUTTON, ON); // only session 1 exists
    await reauthAfterCommandTimeout(fake, api);
    fake.setValue(BUTTON, OFF); // session 1 has [ON, OFF], session 2 [OFF]

    control.hold = false;
    held[0].forward();
    await until(() => values(dispatched).length >= 3, 2000, 'both answers');
    await delay(50);
    const delivered = values(dispatched);
    assert.deepEqual(delivered[0], ON, 'the press is delivered');
    assert.equal(delivered.filter((value) => value.type === 'boolean' && value.value).length, 1, 'exactly one press');
    assert.deepEqual(delivered[delivered.length - 1], OFF, 'the button ends released (a repeated release does nothing)');
  } finally {
    loop.stop();
    fake.close();
    await delay(20);
  }
});
