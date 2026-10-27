import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsReconnect } from '../lib/connection-check';
import { BUTTON, connectedApi } from './helpers/setup';
import { delay, until } from './helpers/wait';

test('the batch poll and health check do not reconnect during a re-auth', async () => {
  const { fake, api } = await connectedApi();
  assert.equal(await api.enableNotifications([BUTTON]), true);
  fake.expireSession();
  const release = fake.holdAuthentication();

  // The long-poll hits the expired session and starts a silent re-auth
  const poll = api.waitForChanges(1);
  await until(() => fake.count('authenticate') === 2, 2000, 're-auth login');

  let decided = false;
  const decision = needsReconnect(api).then((value) => {
    decided = true;
    return value;
  });
  await delay(20);
  const decidedDuringReauth = decided;

  release();
  assert.equal(await decision, false, 'no reconnect: the re-auth restores the session');
  assert.equal(decidedDuringReauth, false, 'the decision waits for the re-auth');
  assert.equal(fake.count('authenticate'), 2, 'no second login in parallel');
  assert.notEqual(await poll, null);
});

test('the batch poll and health check still reconnect when the controller is down', async () => {
  const { fake, api } = await connectedApi();
  fake.expireSession();
  fake.failNext('authenticate', 'network');

  const poll = api.waitForChanges(1);
  await until(() => fake.count('authenticate') === 2, 2000, 're-auth login');
  assert.equal(await needsReconnect(api), true);
  assert.equal(await poll, null);
});

test('the batch poll and health check do not reconnect when connected', async () => {
  const { api } = await connectedApi();
  assert.equal(await needsReconnect(api), false);
});
