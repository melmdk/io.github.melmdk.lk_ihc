import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IhcApi } from '../lib/ihc-api';
import { ensureConnected, readyWithin } from '../lib/connection-check';
import { ReconnectScheduler } from '../lib/reconnect-scheduler';
import {
  BUTTON, CREDENTIALS, connectedApi, fakeController, heldLogins,
} from './helpers/setup';
import { delay, flush, until } from './helpers/wait';

/**
 * The app's reconnect path: one ReconnectScheduler whose attempt logs in
 * again like connect() (configure() clears the session, then authenticate()).
 * A wrong "reconnect" decision therefore shows up as an extra login.
 */
function appReconnect(api: IhcApi) {
  let attempts = 0;
  const scheduler = new ReconnectScheduler({
    connect: async () => {
      attempts += 1;
      api.configure({ url: 'http://10.0.0.1', ...CREDENTIALS });
      return api.authenticate();
    },
    setInterval: () => 'retry-timer', // retries are covered in reconnect-scheduler.test.ts
    clearInterval: () => undefined,
    log: () => undefined,
    error: () => undefined,
  });
  return {
    scheduler,
    /** What registerDevice, doBatchPoll and doHealthCheck pass as `reconnect`. */
    trigger: (): void => {
      scheduler.start();
    },
    attempts: (): number => attempts,
  };
}

test('device registration, the batch poll and the health check wait for a re-auth instead of reconnecting', async () => {
  const { fake, api } = await connectedApi();
  assert.equal(await api.enableNotifications([BUTTON]), true);
  const reconnect = appReconnect(api);
  fake.expireSession();
  const release = fake.holdAuthentication();

  // The long-poll hits the expired session and starts a silent re-auth
  const poll = api.waitForChanges(1);
  await until(() => fake.count('authenticate') === 2, 2000, 're-auth login');

  let decided = false;
  const decision = ensureConnected(api, reconnect.trigger).then((connected) => {
    decided = true;
    return connected;
  });
  await delay(20);
  const decidedDuringReauth = decided;

  release();
  const connected = await decision;
  await delay(20); // a wrongly started reconnect would log in now
  assert.equal(reconnect.attempts(), 0, 'no reconnect was started');
  assert.equal(fake.count('authenticate'), 2, 'initial login + the re-auth: no reconnect login');
  assert.equal(connected, true, 'the re-auth restored the session');
  assert.equal(decidedDuringReauth, false, 'the decision waits for the re-auth');
  assert.notEqual(await poll, null);
  reconnect.scheduler.stop();
});

test('the batch poll and the health check released by the same failed re-auth start one reconnect', async () => {
  const fake = fakeController();
  const logins = heldLogins(fake);
  const api = new IhcApi({ transport: logins.transport });
  api.configure({ url: 'http://10.0.0.1', ...CREDENTIALS });
  assert.equal(await api.authenticate(), true);
  const reconnect = appReconnect(api);

  logins.hold();
  fake.expireSession();
  const poll = api.waitForChanges(1);
  await until(() => logins.held.length === 1, 2000, 're-auth login');

  let decided = 0;
  const batchPoll = ensureConnected(api, reconnect.trigger).finally(() => {
    decided += 1;
  });
  const healthCheck = ensureConnected(api, reconnect.trigger).finally(() => {
    decided += 1;
  });
  await delay(20);
  assert.equal(decided, 0, 'both wait for the re-auth');

  logins.held[0].fail(new Error('Request timeout'));
  assert.equal(await poll, null);
  assert.equal(await batchPoll, false);
  assert.equal(await healthCheck, false);
  await until(() => logins.held.length === 2, 2000, 'reconnect login');
  logins.held[1].fail(new Error('Request timeout'));
  await flush();

  assert.equal(reconnect.attempts(), 1, 'one reconnect attempt for both triggers');
  assert.equal(logins.held.length, 2, 're-auth + one reconnect login');
  assert.equal(reconnect.scheduler.isActive(), true, 'the reconnect keeps retrying');
  reconnect.scheduler.stop();
});

test('devices registered while the controller is down start one reconnect', async () => {
  const { fake, api } = await connectedApi();
  const reconnect = appReconnect(api);
  fake.setUnreachable(true);
  assert.equal(await api.waitForChanges(1), null, 'the re-auth failed: the session is lost');

  const registrations = await Promise.all([
    ensureConnected(api, reconnect.trigger),
    ensureConnected(api, reconnect.trigger),
    ensureConnected(api, reconnect.trigger),
  ]);
  await delay(20);

  assert.deepEqual(registrations, [false, false, false]);
  assert.equal(reconnect.attempts(), 1, 'one reconnect, not one connect per device');
  reconnect.scheduler.stop();
});

test('the batch poll and the health check do not reconnect when connected', async () => {
  const { fake, api } = await connectedApi();
  const reconnect = appReconnect(api);
  assert.equal(await ensureConnected(api, reconnect.trigger), true);
  await delay(20);
  assert.equal(reconnect.attempts(), 0);
  assert.equal(fake.count('authenticate'), 1);
});

type TimerCallback = () => void;

test('readyWithin() answers like ready() when it is quick, and false once the limit passes', async () => {
  const pending = new Map<number, TimerCallback>();
  let nextTimer = 1;
  const timers = {
    setTimeout: (callback: TimerCallback): number => {
      const id = nextTimer++;
      pending.set(id, callback);
      return id;
    },
    clearTimeout: (id: unknown): void => {
      pending.delete(id as number);
    },
  };

  const { api } = await connectedApi();
  assert.equal(await readyWithin(api, 10000, timers), true);
  assert.equal(pending.size, 0, 'the timer is cleared when ready() answers');

  const hanging = readyWithin({ ready: () => new Promise<boolean>(() => undefined) }, 10000, timers);
  assert.equal(pending.size, 1);
  [...pending.values()][0](); // 10 s pass
  assert.equal(await hanging, false);

  assert.equal(await readyWithin(undefined, 10000, timers), false, 'no api: not ready');
});
