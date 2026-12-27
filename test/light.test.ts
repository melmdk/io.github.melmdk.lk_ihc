import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HomeyEnv, createDevice } from './helpers/homey-stub';
import type { DeviceUnderTest } from './helpers/homey-stub';
import { until } from './helpers/wait';

const RESOURCE = 1001;

/** A light that is off, and every value written to the controller for it. */
async function light(dimmable = true, accepted = true): Promise<{
  env: HomeyEnv; device: DeviceUnderTest; writes: unknown[];
}> {
  const env = new HomeyEnv();
  env.data = { id: 'device-1', resourceId: RESOURCE };
  env.settings = { dimmable };
  env.values.set(RESOURCE, dimmable ? { type: 'integer', value: 0 } : { type: 'boolean', value: false });
  const writes: unknown[] = [];
  env.useApi({
    ...env.api,
    setResourceValue: async (_resourceId, value) => {
      writes.push('value' in value ? value.value : value);
      return accepted;
    },
  });
  const device = createDevice('light', env);
  await device.onInit();
  await until(() => env.availability.length > 0, 2000, 'the initial sync');
  return { env, device, writes };
}

// Moving the slider of a light that is off makes Homey set onoff and dim together
test('light: turning on with the slider sets only the chosen level, never 100% first', async () => {
  const { env, writes } = await light();
  await env.request({ onoff: true, dim: 0.3 });
  assert.deepEqual(writes, [30]);
});

test('light: the slider level also wins when dim arrives before onoff', async () => {
  const { env, writes } = await light();
  await env.request({ dim: 0.3, onoff: true });
  assert.deepEqual(writes, [30]);
});

test('light: turning on without a level still sets 100%', async () => {
  const { env, writes } = await light();
  await env.request({ onoff: true });
  assert.deepEqual(writes, [100]);
});

test('light: turning off sets 0, also together with a level', async () => {
  const { env, writes } = await light();
  await env.request({ onoff: false });
  await env.request({ onoff: false, dim: 0.3 });
  assert.deepEqual(writes, [0, 0]);
});

test('light: the slider alone sets the level and shows the light as on, or off at 0', async () => {
  const { env, writes } = await light();
  await env.request({ dim: 0.4 });
  assert.equal(env.capabilityValues.get('onoff'), true);
  await env.request({ dim: 0 });
  assert.equal(env.capabilityValues.get('onoff'), false);
  assert.deepEqual(writes, [40, 0]);
});

test('light: a level the controller refuses fails both requests', async () => {
  const { env } = await light(true, false);
  await assert.rejects(env.request({ onoff: true, dim: 0.3 }), /Failed to set/);
});

test('light: a relay is switched with a boolean', async () => {
  const { env, writes } = await light(false);
  await env.request({ onoff: true });
  assert.deepEqual(writes, [true]);
});

test('light: changing the Dimmable setting changes how the light is switched', async () => {
  const { env, device, writes } = await light();
  const setDimmable = (dimmable: boolean) => device.onSettings({
    oldSettings: { dimmable: !dimmable }, newSettings: { dimmable }, changedKeys: ['dimmable'],
  });
  await setDimmable(false);
  await env.request({ onoff: true });
  await setDimmable(true);
  await env.request({ onoff: true, dim: 0.3 });
  assert.deepEqual(writes, [true, 30]);
});

test('light: the "Set brightness" flow card changes the light, not only the value in Homey', async () => {
  const { env, device, writes } = await light();
  await device.setBrightness?.(35);
  assert.deepEqual(writes, [35]);
  assert.equal(env.capabilityValues.get('dim'), 0.35);
  assert.equal(env.capabilityValues.get('onoff'), true);
});

test('light: the "Set brightness" flow card says so when the light is a relay', async () => {
  const { device, writes } = await light(false);
  await assert.rejects(async () => device.setBrightness?.(35), /cannot be dimmed/);
  assert.deepEqual(writes, []);
});
