import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IhcApiOptions } from '../lib/ihc-api';
import type { FakeIhcOptions } from './helpers/fake-ihc';
import {
  BUTTON, CREDENTIALS, DIMMER, RELAY, connectedApi,
} from './helpers/setup';
import { delay, until } from './helpers/wait';

const PRESS = [{ resourceId: BUTTON, value: { type: 'boolean', value: true } }];

/** Logged in and subscribed to the button and the relay, like the app after connect(). */
async function subscribedApi(fakeOptions: FakeIhcOptions = {}, apiOptions: Omit<IhcApiOptions, 'transport'> = {}) {
  const ctx = await connectedApi(fakeOptions, apiOptions);
  assert.equal(await ctx.api.enableNotifications([BUTTON, RELAY]), true);
  return ctx;
}

test('notifications survive a silent re-authentication', async (t) => {
  await t.test('after a SOAP fault (HTTP 500) on a command', async () => {
    const { fake, api } = await subscribedApi();
    fake.expireSession();

    assert.equal(await api.setResourceValue(DIMMER, { type: 'integer', value: 40 }), true);
    assert.equal(fake.count('authenticate'), 2, 'the command re-authenticated');

    fake.setValue(BUTTON, { type: 'boolean', value: true });
    assert.deepEqual(await api.waitForChanges(1), PRESS);
  });

  await t.test('after a SOAP fault sent with HTTP 200', async () => {
    const { fake, api } = await subscribedApi({ faultStatus: 200 });
    fake.expireSession();

    assert.equal(await api.setResourceValue(DIMMER, { type: 'integer', value: 40 }), true);
    assert.equal(fake.count('authenticate'), 2);

    fake.setValue(BUTTON, { type: 'boolean', value: true });
    assert.deepEqual(await api.waitForChanges(1), PRESS);
  });

  await t.test('after a command times out', async () => {
    const { fake, api } = await subscribedApi();
    fake.failNext('setResourceValue', 'timeout');

    assert.equal(await api.setResourceValue(DIMMER, { type: 'integer', value: 40 }), true);
    assert.equal(fake.count('authenticate'), 2);

    fake.setValue(BUTTON, { type: 'boolean', value: true });
    assert.deepEqual(await api.waitForChanges(1), PRESS);
  });

  await t.test('after the long-poll itself fails', async () => {
    const { fake, api } = await subscribedApi();
    fake.failNext('waitForResourceValueChanges', 'network');

    assert.deepEqual(await api.waitForChanges(1), []);
    assert.equal(fake.count('authenticate'), 2);

    fake.setValue(BUTTON, { type: 'boolean', value: true });
    assert.deepEqual(await api.waitForChanges(1), PRESS);
  });

  await t.test('when re-subscribing fails once, the next poll retries it', async () => {
    const { fake, api } = await subscribedApi();
    fake.expireSession();
    fake.failNext('enableRuntimeValueNotifications', 'network');

    assert.equal(await api.setResourceValue(DIMMER, { type: 'integer', value: 40 }), true);
    assert.deepEqual(await api.waitForChanges(1), []);
    assert.deepEqual(fake.subscriptions(), [RELAY, BUTTON]);

    fake.setValue(BUTTON, { type: 'boolean', value: true });
    assert.deepEqual(await api.waitForChanges(1), PRESS);
  });
});

test('a long-poll that keeps failing after a re-auth is an error, so the loop backs off', async () => {
  const { fake, api } = await subscribedApi();
  fake.failNext('waitForResourceValueChanges', 'network', 3);

  assert.deepEqual(await api.waitForChanges(1), [], 'the first failure re-authenticates and the loop polls again at once');
  assert.equal(await api.waitForChanges(1), null, 'failing again on the fresh session is an error');
  assert.equal(await api.waitForChanges(1), null);
  assert.equal(fake.count('authenticate'), 4, 'one re-auth per failed poll, no retried polls');

  fake.setValue(BUTTON, { type: 'boolean', value: true });
  assert.deepEqual(await api.waitForChanges(1), PRESS, 'a working poll delivers the change');

  fake.failNext('waitForResourceValueChanges', 'network');
  assert.deepEqual(await api.waitForChanges(1), [], 'after a working poll, one failure polls again at once');
});

test('concurrent requests during re-auth all wait for login and re-subscribe once', async () => {
  const { fake, api } = await subscribedApi();
  fake.expireSession();
  const release = fake.holdAuthentication();

  const relay = api.setResourceValue(RELAY, { type: 'boolean', value: true });
  const dimmer = api.setResourceValue(DIMMER, { type: 'integer', value: 50 });
  const values = api.getResourceValues([DIMMER, BUTTON]);
  const poll = api.waitForChanges(1);

  await until(() => fake.count('authenticate') === 2, 2000, 're-auth login');
  await delay(20); // let every request hit the expired session and join the re-auth
  release();

  assert.equal(await relay, true);
  assert.equal(await dimmer, true);
  assert.deepEqual((await values).get(BUTTON), { type: 'boolean', value: false });
  assert.notEqual(await poll, null);

  assert.equal(fake.count('authenticate'), 2, 'initial login + one re-auth');
  assert.equal(fake.count('enableRuntimeValueNotifications'), 2, 'initial subscribe + one re-subscribe');
  assert.deepEqual(fake.subscriptions(), [RELAY, BUTTON]);
});

test('re-authentication is logged without the password', async () => {
  const lines: string[] = [];
  const logger = {
    log: (...args: unknown[]) => lines.push(args.map(String).join(' ')),
    error: (...args: unknown[]) => lines.push(args.map(String).join(' ')),
  };
  const { fake, api } = await subscribedApi({}, { logger });

  fake.expireSession();
  assert.equal(await api.setResourceValue(RELAY, { type: 'boolean', value: true }), true);
  assert.ok(
    lines.some((line) => /^Re-authenticated with IHC controller \(reason: setResourceValue: .+\)$/.test(line)),
    `missing re-auth line in ${JSON.stringify(lines)}`,
  );
  assert.ok(lines.includes('Re-enabled notifications for 2 resources'), `missing re-subscribe line in ${JSON.stringify(lines)}`);

  fake.setUnreachable(true);
  assert.equal(await api.setResourceValue(RELAY, { type: 'boolean', value: false }), false);
  assert.ok(lines.some((line) => line.startsWith('Re-authentication with IHC controller failed')));

  assert.ok(!lines.some((line) => line.includes(CREDENTIALS.password)), 'the password must never be logged');
});
