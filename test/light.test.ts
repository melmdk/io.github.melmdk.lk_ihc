import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HomeyEnv, createDevice } from './helpers/homey-stub';
import type { DeviceUnderTest } from './helpers/homey-stub';
import { until } from './helpers/wait';
import { DEFAULTS } from '../lib/constants';

const RESOURCE = 1001;

/** A light that is off, and every value written to the controller for it. */
async function light(dimmable = true, accepted = true, writeMs = 0): Promise<{
  env: HomeyEnv; device: DeviceUnderTest; writes: unknown[]; steps: unknown[];
}> {
  const env = new HomeyEnv();
  env.data = { id: 'device-1', resourceId: RESOURCE };
  env.settings = { dimmable };
  env.values.set(RESOURCE, dimmable ? { type: 'integer', value: 0 } : { type: 'boolean', value: false });
  const writes: unknown[] = [];
  const steps: unknown[] = []; // the writes, and the waits for the light to turn on
  const { setTimeout: hold } = env.homey;
  env.homey.setTimeout = (callback, ms) => {
    if (ms !== DEFAULTS.TURN_ON_TIME) return hold(callback, ms);
    steps.push('wait');
    setImmediate(callback);
    return 0;
  };
  env.useApi({
    ...env.api,
    setResourceValue: async (_resourceId, value) => {
      writes.push('value' in value ? value.value : value);
      steps.push(writes[writes.length - 1]);
      if (writeMs) await new Promise((resolve) => setTimeout(resolve, writeMs));
      return accepted;
    },
  });
  const device = createDevice('light', env);
  await device.onInit();
  await until(() => env.availability.length > 0, 2000, 'the initial sync');
  return {
    env, device, writes, steps,
  };
}

// A dimmer that is off stays dark when it only gets a level: it must be turned on first.
// Moving the slider of a light that is off makes Homey set onoff and dim together.
test('light: turning on with the slider turns the light on first, then sets the chosen level', async () => {
  const { env, writes } = await light();
  await env.request({ onoff: true, dim: 0.1 });
  assert.deepEqual(writes, [100, 10]);
});

test('light: the level waits a moment after turning on, as a dimmer can miss it when sent at once', async () => {
  const { env, steps } = await light();
  await env.request({ dim: 0.1 });
  await env.request({ dim: 0.2 });
  assert.deepEqual(steps, [100, 'wait', 10, 20]);
});

test('light: a light that is on only gets the new level', async () => {
  const { env, writes } = await light();
  await env.callbacks.get('device-1')?.({ type: 'integer', value: 80 });
  await env.request({ onoff: true, dim: 0.1 });
  await env.request({ dim: 0.2 });
  assert.deepEqual(writes, [10, 20]);
});

test('light: a light turned on here only gets the new level, also before the controller reports it', async () => {
  const { env, writes } = await light();
  await env.request({ onoff: true });
  await env.request({ dim: 0.1 });
  assert.deepEqual(writes, [100, 10]);
});

test('light: a light turned off in the house is turned on first again', async () => {
  const { env, writes } = await light();
  await env.request({ dim: 0.1 });
  await env.callbacks.get('device-1')?.({ type: 'integer', value: 0 });
  await env.request({ dim: 0.2 });
  assert.deepEqual(writes, [100, 10, 100, 20]);
});

// Homey's screen can stay at 100% when the level follows within a few milliseconds
test('light: the 100% used to turn the light on is not shown', async () => {
  const { env } = await light();
  const report = (value: number) => env.callbacks.get('device-1')?.({ type: 'integer', value });
  await env.request({ dim: 0.1 });
  await report(100);
  assert.equal(env.capabilityValues.get('dim'), 0.1);
  await report(10);
  assert.equal(env.capabilityValues.get('dim'), 0.1);
  await report(100); // someone turns it fully on in the house
  assert.equal(env.capabilityValues.get('dim'), 1);
});

test('light: 100% is shown after all when no level follows', async () => {
  const { env } = await light();
  await env.request({ dim: 0.1 });
  await env.callbacks.get('device-1')?.({ type: 'integer', value: 100 });
  env.elapse();
  await until(() => env.capabilityValues.get('dim') === 1, 2000, 'the held level');
});

test('light: a light turned off right after stays shown as off', async () => {
  const { env } = await light();
  const report = (value: number) => env.callbacks.get('device-1')?.({ type: 'integer', value });
  await env.request({ dim: 0.1 });
  await report(100);
  await report(0);
  env.elapse();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(env.capabilityValues.get('dim'), 0);
  assert.equal(env.capabilityValues.get('onoff'), false);
});

test('light: 100% is shown when the controller takes "on" but refuses the level', async () => {
  const { env } = await light();
  let writes = 0;
  env.useApi({
    ...env.api,
    setResourceValue: async () => {
      writes += 1;
      if (writes > 1) return false;
      await env.callbacks.get('device-1')?.({ type: 'integer', value: 100 });
      return true;
    },
  });
  await assert.rejects(env.request({ dim: 0.1 }), /Failed to set/);
  await until(() => env.capabilityValues.get('dim') === 1, 2000, 'the held level');
});

test('light: turning on at 100% is one write', async () => {
  const { env, writes } = await light();
  await env.request({ onoff: true, dim: 1 });
  assert.deepEqual(writes, [100]);
});

test('light: a new level while the light is being turned on comes last', async () => {
  const { env, writes } = await light(true, true, 400);
  const first = env.request({ dim: 0.1 });
  await until(() => writes.length === 1, 2000, 'the light to be turned on');
  await Promise.all([first, env.request({ dim: 0.5 })]);
  assert.deepEqual(writes, [100, 10, 50]);
});

test('light: no level is sent when the controller refuses to turn the light on', async () => {
  const { env, writes } = await light(true, false);
  await assert.rejects(env.request({ dim: 0.1 }), /Failed to set/);
  assert.deepEqual(writes, [100]);
});

test('light: a refused request does not block the next one', async () => {
  const { env, writes } = await light(true, false);
  await assert.rejects(env.request({ dim: 0.1 }), /Failed to set/);
  await assert.rejects(env.request({ onoff: false }), /Failed to set/);
  assert.deepEqual(writes, [100, 0]);
});

test('light: turning on at a level fires "turned on" once', async () => {
  const { env } = await light();
  await env.request({ dim: 0.1 });
  await env.callbacks.get('device-1')?.({ type: 'integer', value: 100 });
  await env.callbacks.get('device-1')?.({ type: 'integer', value: 10 });
  assert.deepEqual(env.triggers, ['light_turned_on']);
});

test('light: the slider level also wins when dim arrives before onoff', async () => {
  const { env, writes } = await light();
  await env.request({ dim: 0.3, onoff: true });
  assert.deepEqual(writes, [100, 30]);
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
  assert.deepEqual(writes, [100, 40, 0]);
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
  await env.request({ onoff: false });
  await setDimmable(true);
  await env.request({ onoff: true, dim: 0.3 });
  assert.deepEqual(writes, [true, false, 100, 30]);
});

test('light: the "Set brightness" flow card changes the light, not only the value in Homey', async () => {
  const { env, device, writes } = await light();
  await device.setBrightness?.(35);
  assert.deepEqual(writes, [100, 35]);
  assert.equal(env.capabilityValues.get('dim'), 0.35);
  assert.equal(env.capabilityValues.get('onoff'), true);
});

test('light: the "Set brightness" flow card says so when the light is a relay', async () => {
  const { device, writes } = await light(false);
  await assert.rejects(async () => device.setBrightness?.(35), /cannot be dimmed/);
  assert.deepEqual(writes, []);
});
