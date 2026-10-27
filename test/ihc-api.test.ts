import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IhcApi } from '../lib/ihc-api';
import {
  BUTTON, CREDENTIALS, DIMMER, RELAY, connectedApi, fakeController,
} from './helpers/setup';

test('login opens a session on the controller', async () => {
  const { fake, api } = await connectedApi();
  assert.equal(api.isAuthenticated(), true);
  assert.equal(fake.latestSession, 'fake-session-1');
});

test('a wrong password is rejected', async () => {
  const fake = fakeController();
  const api = new IhcApi({ transport: fake.transport });
  api.configure({ url: 'http://10.0.0.1', username: CREDENTIALS.username, password: 'wrong' });
  assert.equal(await api.authenticate(), false);
  assert.equal(api.isAuthenticated(), false);
});

test('a successful command still returns true', async () => {
  const { fake, api } = await connectedApi();
  assert.equal(await api.setResourceValue(RELAY, { type: 'boolean', value: true }), true);
  assert.equal(await api.setResourceValue(DIMMER, { type: 'integer', value: 60 }), true);
  const values = await api.getResourceValues([RELAY, DIMMER]);
  assert.deepEqual(values.get(RELAY), { type: 'boolean', value: true });
  assert.deepEqual(values.get(DIMMER), { type: 'integer', value: 60 });
  assert.equal(fake.count('authenticate'), 1);
});

test('a real failure still returns false', async (t) => {
  await t.test('when the controller rejects the command', async () => {
    const { api } = await connectedApi();
    assert.equal(await api.setResourceValue(9999, { type: 'boolean', value: true }), false);
  });

  await t.test('when the controller is unreachable', async () => {
    const { fake, api } = await connectedApi();
    fake.setUnreachable(true);
    assert.equal(await api.setResourceValue(RELAY, { type: 'boolean', value: true }), false);
    assert.equal(await api.getSystemInfo(), null);
    assert.equal(await api.waitForChanges(1), null);
  });
});

test('subscribed changes are delivered by waitForChanges', async () => {
  const { fake, api } = await connectedApi();
  assert.equal(await api.enableNotifications([BUTTON, RELAY]), true);
  assert.deepEqual(fake.subscriptions(), [RELAY, BUTTON]);

  assert.deepEqual(await api.waitForChanges(1), []);

  fake.setValue(BUTTON, { type: 'boolean', value: true });
  assert.deepEqual(await api.waitForChanges(1), [{ resourceId: BUTTON, value: { type: 'boolean', value: true } }]);
});
