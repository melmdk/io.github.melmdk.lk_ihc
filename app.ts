'use strict';

import Homey from 'homey';
import { IhcApi } from './lib/ihc-api';
import { NotificationLoop } from './lib/notification-loop';
import { ensureConnected } from './lib/connection-check';
import { ReconnectScheduler } from './lib/reconnect-scheduler';
import { removeDevice, resourceIdsOf } from './lib/device-resources';
import { ValueChanges } from './lib/value-changes';
import { ResourceHolds } from './lib/resource-hold';
import { parseAirlinkSerials } from './lib/airlink';
import { lowBatteryDevices } from './lib/battery-status';
import { IhcProjectParser } from './lib/ihc-project';
import type { IhcConfig, IhcValue, ResourceChange } from './lib/ihc-types';
import { DEFAULTS } from './lib/constants';

type DeviceUpdateCallback = (value: IhcValue) => void;
type BatteryUpdateCallback = (lowBattery: boolean) => void;
type SignalUpdateCallback = (signal: number) => void;

interface RegisteredDevice {
  resourceId: number;
  callback: DeviceUpdateCallback;
}

/** A requestResourceValue() caller waiting for the next batched read */
interface ValueWaiter {
  resolve: (value: IhcValue | null) => void;
  reject: (error: Error) => void;
}

interface RegisteredBatteryDevice {
  sensorName: string;  // Name as it appears in IHC log (e.g., "Bathroom / Tryk 4 tast (Bathroom)")
  callback: BatteryUpdateCallback;
  /** What the device was last told; undefined until the first check */
  low?: boolean;
}

interface RegisteredAirlinkDevice {
  ihcId: number;  // Product or resource ID in the IHC project
  callback: SignalUpdateCallback;
}

class IhcApp extends Homey.App {
  public api!: IhcApi;
  private reconnect!: ReconnectScheduler;
  private batchPollTimer: NodeJS.Timeout | null = null;
  private healthCheckTimer: NodeJS.Timeout | null = null;
  private notificationLoop!: NotificationLoop;
  private notificationsEnabled = false;
  private registeredDevices = new Map<string, RegisteredDevice>();
  private registeredBatteryDevices = new Map<string, RegisteredBatteryDevice>();
  private registeredAirlinkDevices = new Map<string, RegisteredAirlinkDevice>();
  /** Serial numbers of the wireless products, by product and resource ID; empty until needed */
  private airlinkSerials = new Map<number, number>();
  /** IDs looked up in the project that is in airlinkSerials (wired ones have no serial number) */
  private airlinkIdsLookedUp = new Set<number>();
  /** The controller has answered the list of wireless devices */
  private airlinkAnswers = false;
  private statusCheckTimer: NodeJS.Timeout | null = null;
  private statusCheckSoon: NodeJS.Timeout | null = null;
  private settingsTimer: NodeJS.Timeout | null = null;
  private readonly changes = new ValueChanges();
  private holds!: ResourceHolds;
  /** Changes may have been missed: poll at the next tick even while notifications work */
  private pollDue = true;
  private lastPollAt = 0;
  private healthCheckInterval = 5 * 60 * 1000; // Check connection every 5 minutes
  private currentConfig: IhcConfig | null = null;
  private consecutivePollErrors = 0;
  private pendingValueRequests = new Map<number, ValueWaiter[]>();
  private batchRequestScheduled = false;

  async onInit() {
    this.api = new IhcApi({
      logger: { log: this.log.bind(this), error: this.error.bind(this) },
      onSubscribed: () => {
        this.pollDue = true;
      },
    });
    this.holds = new ResourceHolds({
      write: (resourceId, on) => this.api.setResourceValue(resourceId, { type: 'boolean', value: on }),
      sleep: (ms) => new Promise((resolve) => {
        this.homey.setTimeout(resolve, ms);
      }),
    });
    this.notificationLoop = new NotificationLoop({
      waitForChanges: () => this.api.waitForChanges(),
      dispatch: (changes) => this.dispatchChangesToDevices(changes),
      prepare: () => this.enableNotificationsForAllDevices(),
      shouldRun: () => this.registeredDevices.size > 0,
      onGiveUp: () => this.onNotificationLoopGaveUp(),
      log: this.log.bind(this),
      error: this.error.bind(this),
    });
    this.reconnect = new ReconnectScheduler({
      connect: () => (this.currentConfig ? this.connect(this.currentConfig) : Promise.resolve(false)),
      setInterval: (callback, ms) => this.homey.setInterval(callback, ms),
      clearInterval: (handle) => this.homey.clearInterval(handle as NodeJS.Timeout),
      log: this.log.bind(this),
      error: this.error.bind(this),
    });
    this.log('LK IHC Control app initialized');

    // Register flow cards
    this.registerFlowActions();
    this.registerFlowConditions();

    this.homey.settings.on('set', (key: string) => this.onSettingChanged(key));

    // Auto-connect using saved credentials
    await this.autoConnect();
  }

  /**
   * Reconnect when the user saves another address or login
   */
  private onSettingChanged(key: string): void {
    if (!['controllerUrl', 'username', 'password'].includes(key)) {
      return;
    }
    if (this.settingsTimer) {
      this.homey.clearTimeout(this.settingsTimer);
    }
    this.settingsTimer = this.homey.setTimeout(() => {
      this.settingsTimer = null;
      const config = this.savedConfig();
      const current = this.currentConfig;
      if (!config || (config.url === current?.url && config.username === current.username && config.password === current.password)) {
        return;
      }
      this.log('Connection settings changed, reconnecting');
      this.currentConfig = config;
      // Another controller can have another project
      this.airlinkSerials.clear();
      this.airlinkIdsLookedUp.clear();
      this.stopReconnect();
      this.triggerReconnect();
    }, DEFAULTS.SETTINGS_DELAY);
  }

  /**
   * The saved address and login, or null when incomplete
   */
  private savedConfig(): IhcConfig | null {
    const url = this.homey.settings.get('controllerUrl');
    const username = this.homey.settings.get('username');
    const password = this.homey.settings.get('password');
    return url && username && password ? { url, username, password } : null;
  }

  /**
   * Auto-connect using saved credentials from app settings
   */
  private async autoConnect(): Promise<void> {
    const config = this.savedConfig();
    if (config) {
      this.log('Auto-connecting with saved credentials...');
      this.currentConfig = config;
      const success = await this.connect(config);
      if (success) {
        this.log('Auto-connect successful');
      } else {
        this.log('Auto-connect failed, will retry on device registration');
      }
    } else {
      this.log('No saved credentials, waiting for configuration');
    }
  }

  /**
   * Register a device for updates
   */
  registerDevice(deviceId: string, resourceId: number, callback: DeviceUpdateCallback): void {
    const isNewResource = ![...this.registeredDevices.values()].some((d) => d.resourceId === resourceId);
    this.registeredDevices.set(deviceId, { resourceId, callback });
    this.log(`Registered device ${deviceId} for updates (resource: ${resourceId})`);

    // Connect, or start real-time updates, once any login in progress has finished
    this.afterDeviceRegistered(isNewResource).catch((error) => {
      this.error(`Failed to connect or enable notifications after registering device ${deviceId}:`, error);
    });

    // Start batch polling as fallback if not already running
    if (!this.batchPollTimer && this.registeredDevices.size > 0) {
      this.startBatchPolling();
    }
  }

  /**
   * Follow-up of registerDevice(). isAuthenticated() is false during every
   * re-auth, so this waits for logins in progress instead of starting a
   * redundant connect or skipping the notification loop start.
   */
  private async afterDeviceRegistered(isNewResource: boolean): Promise<void> {
    const connected = await ensureConnected(this.api, () => {
      if (this.currentConfig && !this.reconnect.isActive()) {
        this.log('Not connected, attempting to connect...');
        this.triggerReconnect();
      }
    });
    if (!connected) {
      return;
    }

    if (!this.notificationLoop.isRunning()) {
      await this.startNotificationLoop();
    } else if (isNewResource && this.notificationsEnabled) {
      // Re-enable notifications with new resource
      await this.enableNotificationsForAllDevices();
    }
  }

  /**
   * Request a resource value, batched with other concurrent requests.
   * All calls within the same microtask are combined into a single getResourceValues() SOAP call.
   */
  requestResourceValue(resourceId: number): Promise<IhcValue | null> {
    return new Promise((resolve, reject) => {
      if (!this.pendingValueRequests.has(resourceId)) {
        this.pendingValueRequests.set(resourceId, []);
      }
      this.pendingValueRequests.get(resourceId)!.push({ resolve, reject });

      if (!this.batchRequestScheduled) {
        this.batchRequestScheduled = true;
        Promise.resolve()
          .then(() => this.flushPendingRequests())
          .catch((error) => this.error('Failed to flush batched value requests:', error));
      }
    });
  }

  /**
   * Flush all pending value requests in a single batch call
   */
  private async flushPendingRequests(): Promise<void> {
    this.batchRequestScheduled = false;
    const pending = new Map(this.pendingValueRequests);
    this.pendingValueRequests.clear();

    const resourceIds = [...pending.keys()];
    const mark = this.changes.mark();
    try {
      const values = await this.api.getResourceValues(resourceIds);
      for (const [resourceId, waiters] of pending) {
        const value = this.changes.since(mark, resourceId) ?? values.get(resourceId) ?? null;
        if (value === null) {
          this.pollDue = true;
        }
        for (const waiter of waiters) {
          waiter.resolve(value);
        }
      }
    } catch (error) {
      for (const waiters of pending.values()) {
        for (const waiter of waiters) {
          waiter.reject(error as Error);
        }
      }
    }
  }

  /**
   * Unregister a device from updates
   */
  unregisterDevice(deviceId: string): void {
    const remainingResourceIds = removeDevice(this.registeredDevices, deviceId);
    this.log(`Unregistered device ${deviceId} from updates`);

    // No device uses its resource any more: don't re-subscribe it after the next re-auth
    if (remainingResourceIds) {
      this.api.setNotificationResources(remainingResourceIds);
    }

    // Stop everything if no more devices
    if (this.registeredDevices.size === 0) {
      this.stopBatchPolling();
      this.stopNotificationLoop();
    }
  }

  /**
   * Register a device for battery updates
   * @param deviceId - Unique device identifier
   * @param sensorName - Name as it appears in IHC log (e.g., "Bathroom / Tryk 4 tast (Bathroom)")
   * @param callback - Told the battery status at the first check and when it changes
   */
  registerBatteryDevice(deviceId: string, sensorName: string, callback: BatteryUpdateCallback): void {
    this.registeredBatteryDevices.set(deviceId, { sensorName, callback });
    this.scheduleStatusCheck();
  }

  unregisterBatteryDevice(deviceId: string): void {
    this.registeredBatteryDevices.delete(deviceId);
  }

  /**
   * Register a device for its wireless signal. Every light, switch and push button
   * registers; `callback` is only called for the wireless ones.
   * @param ihcId - ID of the product, or of a resource in it, in the IHC project
   */
  registerAirlinkDevice(deviceId: string, ihcId: number, callback: SignalUpdateCallback): void {
    this.registeredAirlinkDevices.set(deviceId, { ihcId, callback });
    this.scheduleStatusCheck();
  }

  unregisterAirlinkDevice(deviceId: string): void {
    this.registeredAirlinkDevices.delete(deviceId);
  }

  /**
   * Check battery and signal soon, and from then on every hour
   */
  private scheduleStatusCheck(): void {
    if (!this.statusCheckTimer) {
      this.statusCheckTimer = this.homey.setInterval(() => this.runStatusCheck(), DEFAULTS.STATUS_CHECK_INTERVAL);
    }
    if (!this.statusCheckSoon) {
      this.statusCheckSoon = this.homey.setTimeout(() => {
        this.statusCheckSoon = null;
        this.runStatusCheck();
      }, DEFAULTS.STATUS_CHECK_DELAY);
    }
  }

  private runStatusCheck(): void {
    this.checkDeviceStatus().catch((error) => this.error('Failed to check battery and signal:', error));
  }

  /**
   * Read signal and battery of the wireless devices, and the battery warnings in the controller's log
   */
  private async checkDeviceStatus(): Promise<void> {
    // Waits for a login in progress instead of skipping the check during a re-auth
    if (this.registeredBatteryDevices.size + this.registeredAirlinkDevices.size === 0 || !(await this.api.ready())) {
      return;
    }

    const lowDevices = new Set<string>();
    const readings = this.registeredAirlinkDevices.size > 0 ? await this.api.getAirlinkReadings() : null;
    if (readings) {
      this.airlinkAnswers = true;
      await this.lookUpAirlinkSerials().catch((error) => this.error('Failed to find the wireless devices in the IHC project:', error));
      for (const [deviceId, device] of this.registeredAirlinkDevices) {
        const reading = readings.get(this.airlinkSerials.get(device.ihcId) ?? 0);
        if (reading) {
          device.callback(reading.signal);
          if (reading.lowBattery) lowDevices.add(deviceId);
        }
      }
    }

    if (this.registeredBatteryDevices.size === 0) {
      return;
    }
    const logText = await this.api.getUserLog();
    // A warning in one of them is enough; "fine" takes both, or the log alone without a wireless service
    const complete = logText !== null && (readings !== null || !this.airlinkAnswers);
    const names = new Map([...this.registeredBatteryDevices].map(([deviceId, device]) => [deviceId, device.sensorName]));
    lowBatteryDevices(names, this.api.parseBatteryWarnings(logText ?? '')).forEach((deviceId) => lowDevices.add(deviceId));

    for (const [deviceId, device] of this.registeredBatteryDevices) {
      const low = lowDevices.has(deviceId);
      // Told once, so that a warning the user has reset does not come back every hour
      if (device.low !== low && (low || complete)) {
        device.low = low;
        device.callback(low);
      }
    }
  }

  /**
   * Find the serial numbers in the IHC project. It is downloaded once, and again when a new device is added.
   */
  private async lookUpAirlinkSerials(): Promise<void> {
    const ids = [...this.registeredAirlinkDevices.values()].map((device) => device.ihcId);
    if (ids.every((id) => this.airlinkIdsLookedUp.has(id))) {
      return;
    }
    const project = await new IhcProjectParser(this.api).downloadProject();
    if (project) {
      this.airlinkSerials = parseAirlinkSerials(project);
      this.airlinkIdsLookedUp = new Set(ids);
    }
  }

  /**
   * Hold a boolean resource on for a while, then release it
   */
  async holdResource(resourceId: number, durationMs: number): Promise<void> {
    // Waits for an in-flight re-authentication instead of failing fast
    if (!(await this.api.ready())) {
      throw new Error('Not connected to IHC controller');
    }
    await this.holds.hold(resourceId, durationMs);
  }

  /**
   * Enable notifications for all registered resource IDs
   */
  private async enableNotificationsForAllDevices(): Promise<boolean> {
    const resourceIds = resourceIdsOf(this.registeredDevices);
    if (resourceIds.length === 0) {
      this.log('No resources to enable notifications for');
      return false;
    }

    this.log(`Enabling notifications for ${resourceIds.length} resources...`);

    try {
      const success = await this.api.enableNotifications(resourceIds);
      this.notificationsEnabled = success;
      if (success) {
        this.log(`Notifications enabled for ${resourceIds.length} resources`);
      } else {
        this.error('Failed to enable notifications');
      }
      return success;
    } catch (error) {
      this.error('Error enabling notifications:', error);
      this.notificationsEnabled = false;
      return false;
    }
  }

  /**
   * Start the notification loop for real-time updates.
   * Waits for a login in progress instead of skipping the start during a re-auth.
   */
  async startNotificationLoop(): Promise<void> {
    if (this.notificationLoop.isRunning() || this.registeredDevices.size === 0) {
      return;
    }

    if (!(await this.api.ready())) {
      return;
    }

    // Checked again: another caller may have started it while we waited
    if (this.notificationLoop.isRunning() || this.registeredDevices.size === 0) {
      return;
    }

    this.notificationLoop.start();
  }

  /**
   * The notification loop gave up after repeated errors: reconnect
   */
  private onNotificationLoopGaveUp(): void {
    this.notificationsEnabled = false;
    if (this.currentConfig && this.registeredDevices.size > 0) {
      this.log('Notification loop failed, starting reconnection...');
      this.triggerReconnect();
    }
  }

  /**
   * Dispatch resource changes to registered devices
   */
  private dispatchChangesToDevices(changes: ResourceChange[]): void {
    this.changes.record(changes);
    for (const change of changes) {
      for (const [deviceId, device] of this.registeredDevices) {
        if (device.resourceId === change.resourceId) {
          try {
            device.callback(change.value);
          } catch (error) {
            this.error(`Error dispatching change to device ${deviceId}:`, error);
          }
        }
      }
    }
  }

  /**
   * Stop the notification loop
   */
  stopNotificationLoop(): void {
    if (this.notificationLoop.isRunning()) {
      this.notificationLoop.stop();
      this.notificationsEnabled = false;
    }
  }

  /**
   * Start batch polling for all registered devices
   */
  startBatchPolling(): void {
    this.stopBatchPolling();

    if (this.registeredDevices.size === 0) {
      return;
    }

    this.log(`Starting batch polling for ${this.registeredDevices.size} devices`);

    this.pollDue = true;
    this.batchPollTimer = this.homey.setInterval(async () => {
      const resting = this.notificationLoop.isHealthy() && !this.pollDue
        && Date.now() - this.lastPollAt < DEFAULTS.POLLING_INTERVAL_NOTIFIED;
      if (!resting) {
        await this.doBatchPoll();
      }
    }, DEFAULTS.POLLING_INTERVAL);

    // Do immediate poll
    this.doBatchPoll().catch(this.error.bind(this));
  }

  /**
   * Stop batch polling
   */
  stopBatchPolling(): void {
    if (this.batchPollTimer) {
      this.homey.clearInterval(this.batchPollTimer);
      this.batchPollTimer = null;
    }
  }

  /**
   * Perform batch poll for all registered devices
   */
  private async doBatchPoll(): Promise<void> {
    if (this.registeredDevices.size === 0) {
      return;
    }

    // If not authenticated after any login in progress, try to reconnect
    const connected = await ensureConnected(this.api, () => {
      if (this.currentConfig && !this.reconnect.isActive()) {
        this.log('Batch poll: not authenticated, triggering reconnection');
        this.triggerReconnect();
      }
    });
    if (!connected) {
      return;
    }

    // Collect all resource IDs
    const resourceIds = resourceIdsOf(this.registeredDevices);
    const mark = this.changes.mark();
    // Cleared before the request: a login while it runs makes the next poll due again
    this.pollDue = false;

    try {
      // Fetch all values in one request
      const values = await this.api.getResourceValues(resourceIds);

      // Check if we got any values back
      if (values.size === 0 && resourceIds.length > 0) {
        this.consecutivePollErrors++;
        this.pollDue = true;
        this.log(`Batch poll returned no values (${this.consecutivePollErrors}/3)`);

        if (this.consecutivePollErrors >= 3) {
          this.log('Too many empty poll responses, triggering reconnection');
          this.triggerReconnect();
        }
        return;
      }

      // Reset error counter on success
      this.consecutivePollErrors = 0;
      this.lastPollAt = Date.now();

      // Dispatch to devices
      for (const [deviceId, device] of this.registeredDevices) {
        const value = values.get(device.resourceId);
        // A change reported since the request is newer than this answer, and the device has it already
        if (value && !this.changes.since(mark, device.resourceId)) {
          try {
            device.callback(value);
          } catch (error) {
            this.error(`Error updating device ${deviceId}:`, error);
          }
        }
      }
    } catch (error) {
      this.consecutivePollErrors++;
      this.pollDue = true;
      this.error(`Batch poll failed (${this.consecutivePollErrors}/3):`, error);

      if (this.consecutivePollErrors >= 3) {
        this.log('Too many batch poll errors, triggering reconnection');
        this.triggerReconnect();
      }
    }
  }

  /**
   * Register flow card action handlers
   */
  private registerFlowActions(): void {
    // Set brightness action
    const setBrightnessAction = this.homey.flow.getActionCard('set_brightness');
    setBrightnessAction.registerRunListener(async (args) => {
      await args.device.setBrightness(args.brightness);
      return true;
    });

    // Pulse resource action
    const pulseResourceAction = this.homey.flow.getActionCard('pulse_resource');
    pulseResourceAction.registerRunListener(async (args) => {
      await this.holdResource(args.resourceId, args.duration);
      return true;
    });

    // Set resource value action
    const setResourceValueAction = this.homey.flow.getActionCard('set_resource_value');
    setResourceValueAction.registerRunListener(async (args) => {
      const resourceId = args.resourceId;
      const value = args.value;

      // Waits for an in-flight re-authentication instead of failing fast
      if (!(await this.api.ready())) {
        throw new Error('Not connected to IHC controller');
      }

      // The controller takes a value of the resource's own type only
      const current = await this.api.getResourceValue(resourceId);
      if (!current) {
        throw new Error(`IHC resource ${resourceId} could not be read`);
      }
      if (current.type === 'enum') {
        throw new Error(`IHC resource ${resourceId} is a list of choices and cannot be set to a number`);
      }
      const typed: IhcValue = current.type === 'boolean' ? { type: 'boolean', value: value !== 0 } : { type: current.type, value };
      if (!(await this.api.setResourceValue(resourceId, typed))) {
        throw new Error(`The IHC controller did not accept the value for resource ${resourceId}`);
      }
      return true;
    });

    this.log('Flow actions registered');
  }

  /**
   * Register flow card condition handlers
   */
  private registerFlowConditions(): void {
    // Light is on condition
    const lightIsOnCondition = this.homey.flow.getConditionCard('light_is_on');
    lightIsOnCondition.registerRunListener(async (args) => {
      const device = args.device;
      return device.getCapabilityValue('onoff') === true;
    });

    // Switch is on condition
    const switchIsOnCondition = this.homey.flow.getConditionCard('switch_is_on');
    switchIsOnCondition.registerRunListener(async (args) => {
      const device = args.device;
      return device.getCapabilityValue('onoff') === true;
    });

    // Binary sensor is active condition
    const binarySensorActiveCondition = this.homey.flow.getConditionCard('binary_sensor_is_active');
    binarySensorActiveCondition.registerRunListener(async (args) => {
      const device = args.device;
      // Check all possible alarm capabilities
      const alarmCaps = ['alarm_contact', 'alarm_motion', 'alarm_smoke', 'alarm_water', 'alarm_generic'];
      for (const cap of alarmCaps) {
        if (device.hasCapability(cap)) {
          return device.getCapabilityValue(cap) === true;
        }
      }
      return false;
    });

    // Sensor value above condition
    const sensorValueAboveCondition = this.homey.flow.getConditionCard('sensor_value_above');
    sensorValueAboveCondition.registerRunListener(async (args) => {
      const device = args.device;
      const threshold = args.value;
      // Check all possible measure capabilities
      const measureCaps = ['measure_temperature', 'measure_humidity', 'measure_luminance'];
      for (const cap of measureCaps) {
        if (device.hasCapability(cap)) {
          const value = device.getCapabilityValue(cap);
          return value !== null && value > threshold;
        }
      }
      return false;
    });

    this.log('Flow conditions registered');
  }

  /**
   * Configure and connect to IHC controller
   */
  async connect(config: IhcConfig): Promise<boolean> {
    this.currentConfig = config;
    this.api.configure(config);

    try {
      const success = await this.api.authenticate();
      if (success) {
        this.log(`Connected to IHC controller at ${config.url}`);
        this.stopReconnect();
        this.consecutivePollErrors = 0;

        // Start health check to detect session expiry
        this.startHealthCheck();

        // Start notification loop if we have registered devices
        if (this.registeredDevices.size > 0 && !this.notificationLoop.isRunning()) {
          this.startNotificationLoop().catch((error) => this.error('Failed to start the notification loop:', error));
        }

        if (this.registeredBatteryDevices.size + this.registeredAirlinkDevices.size > 0) {
          this.scheduleStatusCheck();
        }

        // Re-enable notifications after all devices have finished registering
        // Device onInit() calls happen concurrently, so wait for them to settle
        this.homey.setTimeout(async () => {
          if (this.notificationLoop.isRunning() && this.registeredDevices.size > 0) {
            this.log('Re-enabling notifications for all registered devices...');
            await this.enableNotificationsForAllDevices();
          }
        }, 5000);

        // Emit connected event
        this.homey.emit('ihc:connected');
      }
      return success;
    } catch (error) {
      this.error('Failed to connect to IHC controller:', error);
      return false;
    }
  }

  /**
   * Trigger reconnection (used internally when connection is lost).
   * At most one reconnect runs: a trigger while one is running does nothing.
   */
  private triggerReconnect(): void {
    if (this.currentConfig && !this.reconnect.isActive()) {
      this.log('Triggering reconnection...');
      this.stopNotificationLoop();
      this.stopHealthCheck();
      this.reconnect.start();
    }
  }

  /**
   * Stop reconnection attempts
   */
  stopReconnect(): void {
    this.reconnect.stop();
  }

  /**
   * Start connection health check
   * Periodically verifies the session is still valid
   */
  private startHealthCheck(): void {
    this.stopHealthCheck();

    this.log('Starting connection health check');
    this.healthCheckTimer = this.homey.setInterval(async () => {
      await this.doHealthCheck();
    }, this.healthCheckInterval);
  }

  /**
   * Stop connection health check
   */
  private stopHealthCheck(): void {
    if (this.healthCheckTimer) {
      this.homey.clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = null;
    }
  }

  /**
   * Perform health check - verify session is still valid
   */
  private async doHealthCheck(): Promise<void> {
    const connected = await ensureConnected(this.api, () => {
      this.log('Health check: not authenticated');
      this.triggerReconnect();
    });
    if (!connected) {
      return;
    }

    try {
      // Try to get system info - this will fail if session expired
      const info = await this.api.getSystemInfo();
      if (!info) {
        this.log('Health check: failed to get system info, session may have expired');
        this.triggerReconnect();
      }
    } catch (error) {
      this.error('Health check failed:', error);
      this.triggerReconnect();
    }
  }

  async onUninit() {
    this.stopReconnect();
    this.stopBatchPolling();
    this.stopNotificationLoop();
    this.stopHealthCheck();
    this.homey.clearInterval(this.statusCheckTimer);
    this.homey.clearTimeout(this.statusCheckSoon);
    this.homey.clearTimeout(this.settingsTimer);
    await this.holds.releaseAll();
  }
}

module.exports = IhcApp;
