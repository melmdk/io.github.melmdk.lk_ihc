import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IhcValue } from '../lib/ihc-types';
import { HomeyEnv, createDevice, settle } from './helpers/homey-stub';
import { until } from './helpers/wait';

const ON: IhcValue = { type: 'boolean', value: true };
const OFF: IhcValue = { type: 'boolean', value: false };

async function started(driver: string, settings: Record<string, unknown>) {
  const env = new HomeyEnv();
  env.data = { id: 'device-1', resourceId: 1001 };
  env.settings = settings;
  env.values.set(1001, OFF);
  const removed: string[] = [];
  const add = env.removedCapabilities.add.bind(env.removedCapabilities);
  env.removedCapabilities.add = (capability) => {
    removed.push(capability);
    return add(capability);
  };
  await createDevice(driver, env).onInit();
  await until(() => env.availability.includes('available'), 2000, 'the initial sync');
  await settle();
  await settle();
  return { env, removed };
}

for (const [driver, settings, card] of [
  ['switch', {}, 'switch_turned_on'],
  ['binary-sensor', { sensorType: 'contact' }, 'binary_sensor_triggered'],
] as const) {
  test(`${driver}: the first change after the app starts fires its flow trigger`, async () => {
    const { env } = await started(driver, settings);
    await env.callbacks.get('device-1')!(ON);
    assert.deepEqual(env.triggers, [card]);
  });
}

test('a generic sensor keeps its capability when the app starts', async () => {
  const { removed } = await started('binary-sensor', { sensorType: 'generic' });
  assert.equal(removed.includes('alarm_generic'), false);
});

for (const [sensorType, capability] of [['moisture', 'alarm_water'], ['light', 'alarm_generic']]) {
  test(`a ${sensorType} detector found in the project uses ${capability}`, async () => {
    const { env } = await started('binary-sensor', { sensorType });
    await env.callbacks.get('device-1')!(ON);
    assert.equal(env.capabilityValues.get(capability), true);
  });
}

for (const driver of ['light', 'switch', 'sensor', 'binary-sensor']) {
  test(`${driver}: a resource ID changed in the settings is still used after a restart`, async () => {
    const env = new HomeyEnv();
    env.data = { id: 'device-1', resourceId: 1001 };
    env.settings = { resourceId: 1002 };
    const read: number[] = [];
    env.app.requestResourceValue = async (resourceId) => {
      read.push(resourceId);
      return OFF;
    };
    await createDevice(driver, env).onInit();
    await until(() => read.length > 0, 2000, 'the initial read');
    assert.deepEqual(read, [1002]);
  });
}
