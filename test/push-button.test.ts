import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IhcValue } from '../lib/ihc-types';
import { HomeyEnv, createDevice, settle } from './helpers/homey-stub';
import { until } from './helpers/wait';

const ON: IhcValue = { type: 'boolean', value: true };
const OFF: IhcValue = { type: 'boolean', value: false };
const BUTTON_1 = 2001;

/** A 4-button remote, all buttons released on the controller, not initialised yet. */
function buttonDevice() {
  const env = new HomeyEnv();
  env.data = { id: 'remote', productId: 0x4102 };
  env.store = {
    buttons: [BUTTON_1, 2002, 2003, 2004].map((ihcId, index) => ({ ihcId, name: `Button ${index + 1}` })),
    ihcName: 'Hall / Remote',
  };
  env.settings = { buttonCount: 4 };
  for (const button of env.store.buttons as Array<{ ihcId: number }>) env.values.set(button.ihcId, OFF);
  const device = createDevice('push-button', env);
  const storedState = (): boolean | undefined => (device as unknown as { buttonStates: Map<number, boolean> }).buttonStates.get(BUTTON_1);
  return { env, device, storedState };
}

/** onInit() starts the initial sync without waiting for it; it ends by marking the device available. */
const synced = (env: HomeyEnv): Promise<void> => until(() => env.availability.includes('available'), 2000, 'the initial sync');

/** The remote after onInit() and its initial sync, with button 1's update callback. */
async function initButton() {
  const { env, device, storedState } = buttonDevice();
  await device.onInit();
  await synced(env);
  const button1 = env.callbacks.get('remote-btn1');
  assert.ok(button1, 'button 1 registered with the app');
  return { env, button1, storedState };
}

/** What the app does with one long-poll answer: call the device for each change without awaiting. */
async function dispatchTogether(callback: (value: IhcValue) => Promise<void> | void, values: IhcValue[]): Promise<void> {
  await Promise.all(values.map((value) => callback(value)));
}

test('a quick tap that arrives as press and release in one update is one press, without a long press', async () => {
  const { env, button1, storedState } = await initButton();

  await dispatchTogether(button1, [ON, OFF]);
  assert.equal(env.pendingTimers, 0, 'the release cancelled the long-press timer');
  env.elapse(); // the long-press threshold passes
  await settle();

  assert.deepEqual(env.triggers, ['push_button_pressed']);
  assert.equal(storedState(), false, 'the button is stored as released');
  assert.equal(env.capabilityValues.get('button_btn1'), false);
});

test('two quick taps within the double-press window are one double press', async () => {
  const { env, button1, storedState } = await initButton();

  await dispatchTogether(button1, [ON, OFF]);
  await dispatchTogether(button1, [ON, OFF]);
  assert.equal(env.pendingTimers, 0, 'no long-press timer left running');
  env.elapse();
  await settle();

  assert.deepEqual(env.triggers, ['push_button_pressed', 'push_button_double_pressed']);
  assert.equal(storedState(), false);
});

test('a press held past the threshold is a long press', async () => {
  const { env, button1, storedState } = await initButton();

  await button1(ON);
  env.elapse(); // held for longer than the threshold
  await button1(OFF);
  await settle();

  assert.deepEqual(env.triggers, ['push_button_pressed', 'push_button_long_pressed']);
  assert.equal(storedState(), false);
});

test('a press that arrives while the device reads its initial state is kept', async () => {
  const { env, device, storedState } = buttonDevice();
  const releaseReads = env.holdReads();

  // onInit() registers the buttons, then reads their state (released) from the controller
  const init = device.onInit();
  await until(() => env.heldReads > 0, 2000, 'the initial read');
  const button1 = env.callbacks.get('remote-btn1');
  assert.ok(button1);

  // The button is pressed before that read answers
  await button1(ON);
  releaseReads();
  await init;
  await synced(env);

  assert.equal(storedState(), true, 'the older initial read did not overwrite the press');
  assert.equal(env.capabilityValues.get('button_btn1'), true);
  assert.deepEqual(env.triggers, ['push_button_pressed']);

  await button1(OFF);
  assert.equal(env.pendingTimers, 0, 'the release was seen and cancelled the long-press timer');
  env.elapse();
  await settle();
  assert.deepEqual(env.triggers, ['push_button_pressed']);
});

test('the device is marked available before the press trigger fires', async () => {
  const { env, button1 } = await initButton();
  env.events.length = 0;

  await button1(ON);

  assert.deepEqual(env.events.slice(0, 2), ['available', 'trigger: push_button_pressed']);
});

test('the "press button" card holds the chosen button for the chosen time', async () => {
  const { env, device } = buttonDevice();
  await device.onInit();
  await device.pressButton!(2, 1500);
  assert.deepEqual(env.holds, [[2002, 1500]]);
  await assert.rejects(device.pressButton!(6, 200), /button 6/i);
});

test('the signal capability is added with the first reading', async () => {
  const { env, device } = buttonDevice();
  env.removedCapabilities.add('measure_ihc_signal');
  await device.onInit();
  assert.ok(env.removedCapabilities.has('measure_ihc_signal'), 'not before there is a reading');
  env.signalCallback!(21);
  await until(() => env.capabilityValues.has('measure_ihc_signal'), 2000, 'the signal');
  assert.equal(env.removedCapabilities.has('measure_ihc_signal'), false);
  assert.equal(env.capabilityValues.get('measure_ihc_signal'), 21);
});

test('the "reset battery" box is unticked after the settings are saved, not while they are', async () => {
  const { env, device } = buttonDevice();
  await device.onInit();
  await device.onSettings({ oldSettings: {}, newSettings: { resetBattery: true }, changedKeys: ['resetBattery'] });
  assert.equal(env.settingsWritten.length, 0, 'Homey refuses setSettings() while onSettings() runs');
  env.elapse();
  assert.deepEqual(env.settingsWritten, [{ resetBattery: false }]);
});
