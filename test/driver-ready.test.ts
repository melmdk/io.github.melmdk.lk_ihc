import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IhcValue } from '../lib/ihc-types';
import { DEFAULTS } from '../lib/constants';
import { HomeyEnv, createDevice } from './helpers/homey-stub';
import type { StubApi } from './helpers/homey-stub';
import { delay, until } from './helpers/wait';

const RESOURCE = 1001;
const UNKNOWN_RESOURCE = 9999;
const NOT_CONNECTED = 'unavailable: Not connected to IHC controller';

/** One driver: how a device of it is set up, and what the controller reads back. */
interface DriverCase {
  driver: string;
  setup: (env: HomeyEnv) => void;
  value: IhcValue;
  /** The driver has a resourceId setting checked against the controller. */
  resourceSetting: boolean;
}

const single = (settings: Record<string, unknown>) => (env: HomeyEnv): void => {
  env.data = { id: 'device-1', resourceId: RESOURCE };
  env.settings = settings;
};

const DRIVERS: DriverCase[] = [
  {
    driver: 'light', setup: single({ dimmable: true }), value: { type: 'integer', value: 40 }, resourceSetting: true,
  },
  {
    driver: 'switch', setup: single({ usePulse: false }), value: { type: 'boolean', value: false }, resourceSetting: true,
  },
  {
    driver: 'sensor', setup: single({ sensorType: 'temperature' }), value: { type: 'float', value: 21.5 }, resourceSetting: true,
  },
  {
    driver: 'binary-sensor', setup: single({ sensorType: 'contact', inverting: false }), value: { type: 'boolean', value: false }, resourceSetting: true,
  },
  {
    driver: 'push-button',
    setup: (env) => {
      env.data = { id: 'remote', productId: 0x4102 };
      env.store = { buttons: [{ ihcId: RESOURCE, name: 'Button 1' }], ihcName: 'Hall / Remote' };
      env.settings = { buttonCount: 1 };
    },
    value: { type: 'boolean', value: false },
    resourceSetting: false,
  },
];

/** An api in the middle of a login: isAuthenticated() is false until finish() is called. */
function loginInProgress(validateResourceId: (resourceId: number) => Promise<boolean> = async () => true) {
  let finish!: (authenticated: boolean) => void;
  const login = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  let authenticated = false;
  const api: StubApi = {
    ready: () => login,
    isAuthenticated: () => authenticated,
    validateResourceId,
  };
  return {
    api,
    finish: (result: boolean): void => {
      authenticated = result;
      finish(result);
    },
  };
}

/** An api whose login never finishes (the controller hangs). */
function hangingLogin(validateResourceId: (resourceId: number) => Promise<boolean> = async () => true): StubApi {
  return {
    ready: () => new Promise<boolean>(() => undefined),
    isAuthenticated: () => false,
    validateResourceId,
  };
}

/** Whether `promise` settles within `ms`. */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return Promise.race([promise.then(() => true, () => true), delay(ms).then(() => false)]);
}

/** Wait until the device's initial sync has decided on its availability. */
const synced = (env: HomeyEnv): Promise<void> => until(() => env.availability.length > 0, 2000, 'the initial sync');

function envFor({ setup, value }: DriverCase): HomeyEnv {
  const env = new HomeyEnv();
  setup(env);
  env.values.set(RESOURCE, value);
  return env;
}

for (const driverCase of DRIVERS) {
  const { driver } = driverCase;

  test(`${driver}: a device that starts during a login waits for it instead of showing "Not connected"`, async () => {
    const env = envFor(driverCase);
    const login = loginInProgress();
    env.useApi(login.api);
    const device = createDevice(driver, env);

    const init = device.onInit();
    await delay(20);
    assert.deepEqual(env.availability, [], 'nothing decided while the login runs');

    login.finish(true);
    await init;
    await synced(env);
    assert.deepEqual(env.availability, ['available']);
  });

  test(`${driver}: a device that starts while the controller is down is still shown as "Not connected"`, async () => {
    const env = envFor(driverCase);
    const login = loginInProgress();
    env.useApi(login.api);
    const device = createDevice(driver, env);

    const init = device.onInit();
    login.finish(false);
    await init;
    await synced(env);
    assert.deepEqual(env.availability, [NOT_CONNECTED]);
  });

  test(`${driver}: device init does not wait for a hanging controller`, async () => {
    const env = envFor(driverCase);
    env.useApi(hangingLogin());
    const device = createDevice(driver, env);

    assert.equal(await settlesWithin(device.onInit(), 200), true, 'onInit() returned');
    assert.ok(env.callbacks.size > 0, 'the device registered for updates');
    assert.deepEqual(env.availability, [], 'nothing decided while the login hangs');
  });

  if (driverCase.resourceSetting) {
    test(`${driver}: a resource ID changed during a login is still checked on the controller`, async () => {
      const env = envFor(driverCase);
      const device = createDevice(driver, env);
      await device.onInit();
      await synced(env);

      const login = loginInProgress(async (resourceId) => resourceId !== UNKNOWN_RESOURCE);
      env.useApi(login.api);
      const saving = device.onSettings({
        oldSettings: { resourceId: RESOURCE },
        newSettings: { resourceId: UNKNOWN_RESOURCE },
        changedKeys: ['resourceId'],
      });
      await delay(20);
      login.finish(true);
      await assert.rejects(saving, new RegExp(`Resource ID ${UNKNOWN_RESOURCE} not found on controller`));
    });

    test(`${driver}: saving a new resource ID waits at most 10 s for a hanging controller, then skips the check`, async () => {
      const env = envFor(driverCase);
      const device = createDevice(driver, env);
      await device.onInit();
      await synced(env);

      let checks = 0;
      env.useApi(hangingLogin(async () => {
        checks += 1;
        return false;
      }));
      const saving = device.onSettings({
        oldSettings: { resourceId: RESOURCE },
        newSettings: { resourceId: UNKNOWN_RESOURCE },
        changedKeys: ['resourceId'],
      });
      await until(() => env.pendingTimerDelays.includes(DEFAULTS.SETTINGS_READY_TIMEOUT), 2000, 'the 10 s limit');
      env.elapse(); // 10 s pass

      assert.equal(await settlesWithin(saving, 200), true, 'the save finished');
      await saving;
      assert.equal(checks, 0, 'the resource ID check was skipped, as when not connected');
    });
  }
}
