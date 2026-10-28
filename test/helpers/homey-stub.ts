/* eslint-disable max-classes-per-file -- the per-test environment and the Device it stands in for belong together */
import Module from 'node:module';
import type { IhcValue } from '../../lib/ihc-types';

/** Resolve on a later turn, like a call into the Homey runtime. */
export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A device's update callback, as it registers it with the app. */
type UpdateCallback = (value: IhcValue) => Promise<void> | void;
/** A this.homey.setTimeout callback. */
type TimerCallback = () => void;

/**
 * Drivers import the Homey runtime, which does not exist under node:test, so
 * `homey` is replaced by a minimal Device. Its async calls (setAvailable,
 * setCapabilityValue, ...) settle on a later turn, like the real runtime, so
 * device callbacks interleave the way they do on a Homey.
 */

/** What the app passes to the drivers through this.homey.app, as far as the drivers use it. */
export interface StubApi {
  ready: () => Promise<boolean>;
  isAuthenticated: () => boolean;
  validateResourceId: (resourceId: number) => Promise<boolean>;
}

/** One device under test: its data, store and settings, the app it talks to, and what it did. */
export class HomeyEnv {
  data: Record<string, unknown> = { id: 'device-1' };
  store: Record<string, unknown> = {};
  settings: Record<string, unknown> = {};
  /** Values requestResourceValue() answers with, by resource ID. */
  values = new Map<number, IhcValue>();
  api: StubApi = {
    ready: async () => true,
    isAuthenticated: () => true,
    validateResourceId: async () => true,
  };

  /** setAvailable/setUnavailable calls, in order. */
  readonly availability: string[] = [];
  /** Flow trigger cards fired, in order. */
  readonly triggers: string[] = [];
  /** Availability calls and triggers together, in call order ('available', 'trigger: <card>', ...). */
  readonly events: string[] = [];
  readonly capabilityValues = new Map<string, unknown>();
  /** Update callbacks the device registered with the app, by device ID. */
  readonly callbacks = new Map<string, UpdateCallback>();
  private readonly timers = new Map<number, { callback: TimerCallback; ms: number }>();
  private nextTimer = 1;
  /** While set, requestResourceValue() reads wait for it (see holdReads()). */
  private readGate: Promise<void> | null = null;
  /** requestResourceValue() calls waiting on the read gate. */
  heldReads = 0;

  readonly app = {
    api: this.api,
    registerDevice: (deviceId: string, _resourceId: number, callback: UpdateCallback): void => {
      this.callbacks.set(deviceId, callback);
    },
    unregisterDevice: (): void => undefined,
    registerBatteryDevice: (): void => undefined,
    unregisterBatteryDevice: (): void => undefined,
    requestResourceValue: async (resourceId: number): Promise<IhcValue | null> => {
      // The controller's answer is read now; a held read answers it later
      const value = this.values.get(resourceId) ?? null;
      if (this.readGate) {
        this.heldReads += 1;
        await this.readGate;
      }
      await settle();
      return value;
    },
  };

  readonly homey = {
    app: this.app,
    flow: {
      getDeviceTriggerCard: (card: string) => ({
        trigger: async (): Promise<void> => {
          this.triggers.push(card);
          this.events.push(`trigger: ${card}`);
        },
      }),
    },
    setTimeout: (callback: TimerCallback, ms: number): number => {
      const id = this.nextTimer++;
      this.timers.set(id, { callback, ms });
      return id;
    },
    clearTimeout: (id: number): void => {
      this.timers.delete(id);
    },
  };

  /** Hold requestResourceValue() answers until the returned function is called. */
  holdReads(): () => void {
    let release!: () => void;
    this.readGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => {
      this.readGate = null;
      release();
    };
  }

  /** Run every pending this.homey.setTimeout callback, as if its delay has passed. */
  elapse(): void {
    const pending = [...this.timers.values()];
    this.timers.clear();
    pending.forEach(({ callback }) => callback());
  }

  /** Number of this.homey.setTimeout timers still pending. */
  get pendingTimers(): number {
    return this.timers.size;
  }

  /** Delays (ms) of the pending this.homey.setTimeout timers. */
  get pendingTimerDelays(): number[] {
    return [...this.timers.values()].map(({ ms }) => ms);
  }

  /** Replace the app's api (keeps this.homey.app pointing at the new one). */
  useApi(api: StubApi): void {
    this.api = api;
    this.app.api = api;
  }
}

let current = new HomeyEnv();

class FakeDevice {
  readonly env = current;
  readonly homey = current.homey;

  getData() {
    return this.env.data;
  }

  getStore() {
    return this.env.store;
  }

  getSetting(key: string) {
    return this.env.settings[key];
  }

  getName() {
    return 'Test device';
  }

  log() {
    // quiet
  }

  error() {
    // quiet
  }

  hasCapability() {
    return true;
  }

  async addCapability() {
    await settle();
  }

  async removeCapability() {
    await settle();
  }

  registerCapabilityListener() {
    // not exercised
  }

  getCapabilityValue(capability: string) {
    return this.env.capabilityValues.get(capability);
  }

  async setCapabilityValue(capability: string, value: unknown) {
    this.env.capabilityValues.set(capability, value);
    await settle();
  }

  async setSettings() {
    await settle();
  }

  async setAvailable() {
    this.env.availability.push('available');
    this.env.events.push('available');
    await settle();
  }

  async setUnavailable(message?: string) {
    this.env.availability.push(`unavailable: ${message}`);
    this.env.events.push(`unavailable: ${message}`);
    await settle();
  }
}

type Loader = (request: string, ...rest: unknown[]) => unknown;
const internals = Module as unknown as { _load: Loader };
const realLoad = internals._load;
internals._load = (request, ...rest) => (
  request === 'homey' ? { Device: FakeDevice } : realLoad.call(Module, request, ...rest)
);

/** The driver device methods the tests call. */
export interface DeviceUnderTest {
  onInit(): Promise<void>;
  onSettings(event: {
    oldSettings: Record<string, unknown>;
    newSettings: Record<string, unknown>;
    changedKeys: string[];
  }): Promise<string | void>;
}

/** Create a device of `driver` (e.g. 'push-button') wired to `env`. */
export function createDevice(driver: string, env: HomeyEnv): DeviceUnderTest {
  current = env;
  // eslint-disable-next-line global-require, import/no-dynamic-require, @typescript-eslint/no-var-requires
  const DeviceClass = require(`../../drivers/${driver}/device`) as new () => DeviceUnderTest;
  return new DeviceClass();
}
