import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IhcApi } from '../lib/ihc-api';
import type { IhcValue } from '../lib/ihc-types';
import type { IhcTransport } from '../lib/ihc-transport';
import type { FakeIhc } from './helpers/fake-ihc';
import {
  BUTTON, CREDENTIALS, RELAY, connectedApi, fakeController,
} from './helpers/setup';
import { delay, until } from './helpers/wait';

const ON: IhcValue = { type: 'boolean', value: true };

/** Once hold() is called, each login waits until the test answers or fails it. */
function heldLogins(fake: FakeIhc) {
  const held: Array<{ answer: () => void; fail: (error: Error) => void }> = [];
  let holding = false;
  const transport: IhcTransport = (request) => {
    if (!holding || request.headers.SOAPAction !== 'authenticate') return fake.transport(request);
    return new Promise((resolve, reject) => {
      held.push({ answer: () => resolve(fake.transport(request)), fail: reject });
    });
  };
  const hold = (): void => {
    holding = true;
  };
  return { transport, held, hold };
}

/** What the device onoff/dim handlers and the flow actions do. */
async function guardedCommand(api: IhcApi, resourceId: number, value: IhcValue): Promise<boolean> {
  if (!(await api.ready())) {
    throw new Error('Not connected to IHC controller');
  }
  return api.setResourceValue(resourceId, value);
}

test('commands wait for an in-flight re-auth instead of failing', async () => {
  const { fake, api } = await connectedApi();
  assert.equal(await api.enableNotifications([BUTTON]), true);
  fake.expireSession();
  const release = fake.holdAuthentication();

  // The long-poll hits the expired session and starts a silent re-auth
  const poll = api.waitForChanges(1);
  await until(() => fake.count('authenticate') === 2, 2000, 're-auth login');
  assert.equal(api.isAuthenticated(), false, 'the session is known to be lost while re-authenticating');

  let readySettled = false;
  const ready = api.ready().then((value) => {
    readySettled = true;
    return value;
  });
  const command = guardedCommand(api, RELAY, ON);

  await delay(20);
  assert.equal(readySettled, false, 'ready() waits for the re-auth');

  release();
  assert.equal(await ready, true);
  assert.equal(await command, true, 'the command issued during the re-auth succeeds');
  assert.equal(fake.count('authenticate'), 2, 'the command joined the re-auth instead of starting another');
  assert.notEqual(await poll, null);
});

test('commands wait for a login in progress', async () => {
  const fake = fakeController();
  const api = new IhcApi({ transport: fake.transport });
  api.configure({ url: 'http://10.0.0.1', ...CREDENTIALS });
  const release = fake.holdAuthentication();

  const login = api.authenticate();
  const command = guardedCommand(api, RELAY, ON);
  await delay(20);
  release();

  assert.equal(await login, true);
  assert.equal(await command, true);
});

test('ready() resolves false when the re-authentication fails', async () => {
  const { fake, api } = await connectedApi();
  fake.expireSession();
  fake.failNext('authenticate', 'network');

  const poll = api.waitForChanges(1);
  await until(() => fake.count('authenticate') === 2, 2000, 're-auth login');
  assert.equal(await api.ready(), false);
  await assert.rejects(guardedCommand(api, RELAY, ON), /Not connected to IHC controller/);
  assert.equal(await poll, null);
});

test('ready() resolves true right away when connected', async () => {
  const { api } = await connectedApi();
  assert.equal(await api.ready(), true);
  assert.equal(await guardedCommand(api, RELAY, ON), true);
});

test('ready() waits for every login in progress', async () => {
  const fake = fakeController();
  const logins = heldLogins(fake);
  const api = new IhcApi({ transport: logins.transport });
  api.configure({ url: 'http://10.0.0.1', ...CREDENTIALS });
  assert.equal(await api.authenticate(), true);
  assert.equal(await api.enableNotifications([BUTTON]), true);

  // The long-poll hits an expired session and starts a silent re-auth
  logins.hold();
  fake.expireSession();
  const poll = api.waitForChanges(1);
  await until(() => logins.held.length === 1, 2000, 're-auth login');

  // connect() during the re-auth: its login waits for the re-auth
  api.configure({ url: 'http://10.0.0.1', ...CREDENTIALS });
  const login = api.authenticate();
  let readySettled = false;
  const ready = api.ready().then((value) => {
    readySettled = true;
    return value;
  });
  await delay(20);
  assert.equal(logins.held.length, 1, 'the connect login waits for the re-auth');

  // The re-auth fails; only then is the connect login sent
  logins.held[0].fail(new Error('Request timeout'));
  assert.equal(await poll, null);
  await until(() => logins.held.length === 2, 2000, 'connect login');
  assert.equal(readySettled, false, 'ready() still waits for the connect login');

  logins.held[1].answer();
  assert.equal(await login, true);
  assert.equal(await ready, true);
  assert.equal(api.isAuthenticated(), true, 'a re-auth that failed earlier does not mark the connect session as lost');
  assert.deepEqual(fake.subscriptions(), [BUTTON]);
});

test('connect() during a re-auth that succeeds logs in after it, so its session is the one in use', async () => {
  const fake = fakeController();
  const logins = heldLogins(fake);
  const api = new IhcApi({ transport: logins.transport });
  api.configure({ url: 'http://10.0.0.1', ...CREDENTIALS });
  assert.equal(await api.authenticate(), true);
  assert.equal(await api.enableNotifications([BUTTON]), true);

  logins.hold();
  fake.expireSession();
  const poll = api.waitForChanges(1);
  await until(() => logins.held.length === 1, 2000, 're-auth login');

  api.configure({ url: 'http://10.0.0.1', ...CREDENTIALS });
  const login = api.authenticate();
  await delay(20);
  assert.equal(logins.held.length, 1, 'the connect login waits for the re-auth');

  logins.held[0].answer();
  await until(() => logins.held.length === 2, 2000, 'connect login after the re-auth');
  logins.held[1].answer();

  assert.equal(await login, true);
  assert.deepEqual(await poll, [], 'the re-auth worked: the loop polls again');
  assert.equal(await api.ready(), true);
  assert.equal(fake.latestSession, 'fake-session-3', 'the connect login came last');
  assert.deepEqual(fake.subscriptions(), [BUTTON], 'the connect session is subscribed');
  fake.setValue(BUTTON, ON);
  assert.deepEqual(await api.waitForChanges(1), [{ resourceId: BUTTON, value: ON }]);
});

test('a re-auth joins a login in progress instead of starting a second one', async () => {
  const { fake, api } = await connectedApi();
  assert.equal(await api.enableNotifications([BUTTON]), true);
  const release = fake.holdAuthentication();

  // connect(): the cookies are cleared and a login is in progress
  api.configure({ url: 'http://10.0.0.1', ...CREDENTIALS });
  const login = api.authenticate();
  await until(() => fake.count('authenticate') === 2, 2000, 'connect login');

  // A request without a session fails and re-authenticates
  const command = api.setResourceValue(RELAY, ON);
  await delay(20);
  release();

  assert.equal(await login, true);
  assert.equal(await command, true, 'the command retried on the connect session');
  assert.equal(fake.count('authenticate'), 2, 'initial login + connect login, no second login in parallel');
  assert.deepEqual(fake.subscriptions(), [BUTTON]);
});
