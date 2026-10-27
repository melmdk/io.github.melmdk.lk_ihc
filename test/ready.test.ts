import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IhcApi } from '../lib/ihc-api';
import type { IhcValue } from '../lib/ihc-types';
import {
  BUTTON, CREDENTIALS, RELAY, connectedApi, fakeController,
} from './helpers/setup';
import { delay, until } from './helpers/wait';

const ON: IhcValue = { type: 'boolean', value: true };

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
