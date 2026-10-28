import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeDevice, resourceIdsOf } from '../lib/device-resources';
import {
  BUTTON, DIMMER, RELAY, connectedApi,
} from './helpers/setup';

/** The app's registeredDevices map (callbacks left out). */
function registered(entries: Record<string, number>): Map<string, { resourceId: number }> {
  return new Map(Object.entries(entries).map(([deviceId, resourceId]) => [deviceId, { resourceId }]));
}

test('a resource no registered device uses is no longer re-subscribed after a re-auth', async () => {
  const { fake, api } = await connectedApi();
  const devices = registered({ button: BUTTON, relay: RELAY, dimmer: DIMMER });
  assert.equal(await api.enableNotifications(resourceIdsOf(devices)), true);

  // What unregisterDevice() does
  const remaining = removeDevice(devices, 'relay');
  if (remaining) api.setNotificationResources(remaining);

  fake.expireSession();
  assert.deepEqual(await api.waitForChanges(1), [], 'the long-poll re-authenticated');
  assert.equal(fake.latestSession, 'fake-session-2');
  assert.deepEqual(fake.subscriptions(), [DIMMER, BUTTON], 'the relay is not re-subscribed');
});

test('a resource another device still uses stays subscribed', () => {
  const devices = registered({ 'button-btn1': BUTTON, 'button-copy': BUTTON, relay: RELAY });
  assert.equal(removeDevice(devices, 'button-copy'), null, 'nothing to change');
  assert.deepEqual(resourceIdsOf(devices), [BUTTON, RELAY]);
});

test('unregistering the last device leaves nothing to re-subscribe', () => {
  const devices = registered({ relay: RELAY });
  assert.deepEqual(removeDevice(devices, 'relay'), []);
  assert.equal(devices.size, 0);
});

test('unregistering an unknown device changes nothing', () => {
  const devices = registered({ relay: RELAY });
  assert.equal(removeDevice(devices, 'nope'), null);
  assert.equal(devices.size, 1);
});
