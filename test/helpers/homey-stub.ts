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
  setResourceValue?: (resourceId: number, value: IhcValue) => Promise<boolean>;
}

type CapabilityListener = (value: unknown) => Promise<void>;
type MultipleCapabilityListener = (values: Record<string, unknown>) => Promise<void>;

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
  readonly capabilityListeners = new Map<string, CapabilityListener>();
  /** Capabilities the device lost; it starts with all it asks about. */
  readonly removedCapabilities = new Set<string>();
  /** Update callbacks the device registered with the app, by device ID. */
  readonly callbacks = new Map<string, UpdateCallback>();
  /** What the device registered to receive its signal strength. */
  signalCallback: ((signal: number) => void) | null = null;
  /** holdResource() calls: resource ID and duration. */
  readonly holds: Array<[number, number]> = [];
  /** setSettings() calls. */
  readonly settingsWritten: Array<Record<string, unknown>> = [];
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
    registerAirlinkDevice: (_deviceId: string, _ihcId: number, callback: (signal: number) => void): void => {
      this.signalCallback = callback;
    },
    unregisterAirlinkDevice: (): void => undefined,
    holdResource: async (resourceId: number, durationMs: number): Promise<void> => {
      this.holds.push([resourceId, durationMs]);
    },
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

  /** Homey asks the device to change these capabilities, all at once and in this order. */
  async request(values: Record<string, unknown>): Promise<void> {
    await Promise.all(Object.entries(values).map(async ([capability, value]) => {
      const listener = this.capabilityListeners.get(capability);
      if (!listener) throw new Error(`Missing Capability Listener: ${capability}`);
      await listener(value);
      this.capabilityValues.set(capability, value);
    }));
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

  hasCapability(capability: string) {
    return !this.env.removedCapabilities.has(capability);
  }

  async addCapability(capability: string) {
    this.env.removedCapabilities.delete(capability);
    await settle();
  }

  async removeCapability(capability: string) {
    this.env.removedCapabilities.add(capability);
    await settle();
  }

  /** The last listener registered for a capability wins, as in the SDK. */
  registerCapabilityListener(capability: string, listener: CapabilityListener) {
    this.env.capabilityListeners.set(capability, listener);
  }

  /** As in the SDK: requests within `timeout` ms of each other reach the listener as one. */
  registerMultipleCapabilityListener(capabilities: string[], listener: MultipleCapabilityListener, timeout = 250) {
    let pending: Array<{ capability: string; value: unknown; resolve: () => void; reject: (error: unknown) => void }> = [];
    let timer: NodeJS.Timeout | undefined;
    const run = async (): Promise<void> => {
      const updates = pending;
      pending = [];
      const values: Record<string, unknown> = {};
      updates.forEach(({ capability, value }) => {
        values[capability] = value;
      });
      try {
        await listener(values);
        updates.forEach(({ resolve }) => resolve());
      } catch (error) {
        updates.forEach(({ reject }) => reject(error));
      }
    };
    capabilities.forEach((capability) => this.registerCapabilityListener(capability, (value) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        run().catch(() => undefined); // run() hands every failure to the requests
      }, timeout);
      return new Promise((resolve, reject) => {
        pending.push({
          capability, value, resolve, reject,
        });
      });
    }));
  }

  /** As in the SDK: runs the listener, then shows the value. */
  async triggerCapabilityListener(capability: string, value: unknown) {
    await this.env.request({ [capability]: value });
  }

  getCapabilityValue(capability: string) {
    return this.env.capabilityValues.get(capability);
  }

  async setCapabilityValue(capability: string, value: unknown) {
    this.env.capabilityValues.set(capability, value);
    await settle();
  }

  async setSettings(settings: Record<string, unknown>) {
    this.env.settingsWritten.push(settings);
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

type FlowListener = (args: Record<string, unknown>) => Promise<unknown>;
interface AppTimer { callback: () => void; ms: number; repeat: boolean }

/** The Homey runtime around the app: settings, action cards and timers the test fires with tick(). */
export class AppEnv {
  private readonly timers = new Map<number, AppTimer>();
  private readonly real = new Set<NodeJS.Timeout>();
  private readonly actions = new Map<string, FlowListener>();
  private readonly settingListeners: Array<(key: string) => void> = [];
  private nextTimer = 1;
  private readonly settings: Record<string, unknown>;

  constructor(settings: Record<string, unknown>) {
    this.settings = settings;
  }

  readonly homey = {
    settings: {
      get: (key: string): unknown => this.settings[key],
      on: (_event: 'set', listener: (key: string) => void): void => {
        this.settingListeners.push(listener);
      },
    },
    flow: {
      getActionCard: (card: string) => ({
        registerRunListener: (listener: FlowListener): void => {
          this.actions.set(card, listener);
        },
      }),
      getConditionCard: () => ({ registerRunListener: (): void => undefined }),
    },
    emit: (): void => undefined,
    setTimeout: (callback: () => void, ms: number): number => {
      // Short waits (a pulse) really pass; the others wait for tick()
      if (ms < 1000) {
        this.real.add(setTimeout(callback, ms));
        return 0;
      }
      return this.add({ callback, ms, repeat: false });
    },
    setInterval: (callback: () => void, ms: number): number => this.add({ callback, ms, repeat: true }),
    clearTimeout: (id: number): void => {
      this.timers.delete(id);
    },
    clearInterval: (id: number): void => {
      this.timers.delete(id);
    },
  };

  private add(timer: AppTimer): number {
    const id = this.nextTimer++;
    this.timers.set(id, timer);
    return id;
  }

  /** Fire the timers with a delay of exactly `ms`. */
  tick(ms: number): void {
    for (const [id, timer] of [...this.timers]) {
      if (timer.ms === ms) {
        if (!timer.repeat) this.timers.delete(id);
        timer.callback();
      }
    }
  }

  stop(): void {
    this.timers.clear();
    this.real.forEach((timer) => clearTimeout(timer));
  }

  /** The user saves an app setting. */
  setSetting(key: string, value: unknown): void {
    this.settings[key] = value;
    this.settingListeners.forEach((listener) => listener(key));
  }

  /** A flow runs an action card. */
  async run(card: string, args: Record<string, unknown>): Promise<unknown> {
    const listener = this.actions.get(card);
    if (!listener) throw new Error(`No listener for ${card}`);
    return listener(args);
  }
}

let currentApp: AppEnv;

class FakeApp {
  readonly homey = currentApp.homey;

  log() {
    // quiet
  }

  error() {
    // quiet
  }
}

type Loader = (request: string, ...rest: unknown[]) => unknown;
const internals = Module as unknown as { _load: Loader };
const realLoad = internals._load;
internals._load = (request, ...rest) => (
  request === 'homey' ? { Device: FakeDevice, App: FakeApp } : realLoad.call(Module, request, ...rest)
);

/** The driver device methods the tests call. */
export interface DeviceUnderTest {
  /** Light only. */
  setBrightness?(percent: number): Promise<void>;
  /** Push button only. */
  pressButton?(button: number, durationMs: number): Promise<void>;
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

/** The parts of the app the tests use. */
export interface AppUnderTest {
  api: { isAuthenticated(): boolean };
  pollDue: boolean;
  onInit(): Promise<void>;
  onUninit(): Promise<void>;
  registerDevice(deviceId: string, resourceId: number, callback: (value: IhcValue) => void): void;
  registerAirlinkDevice(deviceId: string, ihcId: number, callback: (signal: number) => void): void;
  registerBatteryDevice(deviceId: string, sensorName: string, callback: (low: boolean) => void): void;
}

/** Create the app with `env` as its Homey runtime. */
export function createApp(env: AppEnv): AppUnderTest {
  currentApp = env;
  // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
  const AppClass = require('../../app') as new () => AppUnderTest;
  return new AppClass();
}
