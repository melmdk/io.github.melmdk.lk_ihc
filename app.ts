'use strict';

import Homey from 'homey';
import { IhcApi } from './lib/ihc-api';
import type { IhcConfig, IhcValue, ResourceChange } from './lib/ihc-types';
import { DEFAULTS } from './lib/constants';

type DeviceUpdateCallback = (value: IhcValue) => void;
type BatteryUpdateCallback = (lowBattery: boolean) => void;

interface RegisteredDevice {
  resourceId: number;
  callback: DeviceUpdateCallback;
}

interface RegisteredBatteryDevice {
  sensorName: string;  // Name as it appears in IHC log (e.g., "Bathroom A / Tryk 4 tast (Bad)")
  callback: BatteryUpdateCallback;
}

class IhcApp extends Homey.App {
  public api!: IhcApi;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private batchPollTimer: NodeJS.Timeout | null = null;
  private healthCheckTimer: NodeJS.Timeout | null = null;
  private notificationLoopRunning = false;
  private notificationLoopShouldStop = false;
  private notificationsEnabled = false;
  private registeredDevices = new Map<string, RegisteredDevice>();
  private registeredBatteryDevices = new Map<string, RegisteredBatteryDevice>();
  private batchPollInterval = DEFAULTS.POLLING_INTERVAL;
  private batteryCheckTimer: NodeJS.Timeout | null = null;
  private batteryCheckInterval = 60 * 60 * 1000; // Check every hour
  private lowBatterySensorNames = new Set<string>();
  private healthCheckInterval = 5 * 60 * 1000; // Check connection every 5 minutes
  private currentConfig: IhcConfig | null = null;
  private consecutivePollErrors = 0;
  private pendingValueRequests = new Map<number, Array<{ resolve: (v: IhcValue | null) => void; reject: (e: Error) => void }>>();
  private batchRequestScheduled = false;

  async onInit() {
    this.api = new IhcApi({ logger: { log: this.log.bind(this), error: this.error.bind(this) } });
    this.log('LK IHC Control app initialized');

    // Register flow cards
    this.registerFlowActions();
    this.registerFlowConditions();

    // Auto-connect using saved credentials
    await this.autoConnect();
  }

  /**
   * Auto-connect using saved credentials from app settings
   */
  private async autoConnect(): Promise<void> {
    const controllerUrl = this.homey.settings.get('controllerUrl');
    const username = this.homey.settings.get('username');
    const password = this.homey.settings.get('password');

    if (controllerUrl && username && password) {
      this.log('Auto-connecting with saved credentials...');
      const config: IhcConfig = { url: controllerUrl, username, password };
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

    // Try to connect if not authenticated and we have config
    if (!this.api.isAuthenticated() && this.currentConfig) {
      this.log('Not connected, attempting to connect...');
      this.connect(this.currentConfig).catch(this.error.bind(this));
    }

    // Start notification loop if authenticated and not running
    if (this.api.isAuthenticated() && !this.notificationLoopRunning) {
      this.startNotificationLoop();
    } else if (isNewResource && this.notificationsEnabled) {
      // Re-enable notifications with new resource
      this.enableNotificationsForAllDevices();
    }

    // Start batch polling as fallback if not already running
    if (!this.batchPollTimer && this.registeredDevices.size > 0) {
      this.startBatchPolling();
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
        Promise.resolve().then(() => this.flushPendingRequests());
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
    try {
      const values = await this.api.getResourceValues(resourceIds);
      for (const [resourceId, waiters] of pending) {
        const value = values.get(resourceId) || null;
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
    this.registeredDevices.delete(deviceId);
    this.log(`Unregistered device ${deviceId} from updates`);

    // Stop everything if no more devices
    if (this.registeredDevices.size === 0) {
      this.stopBatchPolling();
      this.stopNotificationLoop();
    }
  }

  /**
   * Register a device for battery updates
   * @param deviceId - Unique device identifier
   * @param sensorName - Name as it appears in IHC log (e.g., "Bathroom A / Tryk 4 tast (Bad)")
   * @param callback - Callback to receive battery status updates
   */
  registerBatteryDevice(deviceId: string, sensorName: string, callback: BatteryUpdateCallback): void {
    this.registeredBatteryDevices.set(deviceId, { sensorName, callback });
    this.log(`Registered battery device ${deviceId} (sensor: "${sensorName}")`);

    // Start battery checking if not running
    if (!this.batteryCheckTimer && this.registeredBatteryDevices.size > 0) {
      this.startBatteryChecking();
    }

    // Notify with current known status
    if (this.lowBatterySensorNames.has(sensorName)) {
      callback(true);
    }
  }

  /**
   * Unregister a device from battery updates
   */
  unregisterBatteryDevice(deviceId: string): void {
    this.registeredBatteryDevices.delete(deviceId);
    this.log(`Unregistered battery device ${deviceId}`);

    if (this.registeredBatteryDevices.size === 0) {
      this.stopBatteryChecking();
    }
  }

  /**
   * Start periodic battery status checking
   */
  private startBatteryChecking(): void {
    this.stopBatteryChecking();

    if (this.registeredBatteryDevices.size === 0) {
      return;
    }

    this.log('Starting battery status checking');

    this.batteryCheckTimer = this.homey.setInterval(async () => {
      await this.checkBatteryStatus();
    }, this.batteryCheckInterval);

    // Do immediate check
    this.checkBatteryStatus().catch(this.error.bind(this));
  }

  /**
   * Stop battery status checking
   */
  private stopBatteryChecking(): void {
    if (this.batteryCheckTimer) {
      this.homey.clearInterval(this.batteryCheckTimer);
      this.batteryCheckTimer = null;
    }
  }

  /**
   * Check battery status from controller log
   */
  private async checkBatteryStatus(): Promise<void> {
    if (!this.api.isAuthenticated() || this.registeredBatteryDevices.size === 0) {
      return;
    }

    try {
      const logText = await this.api.getUserLog();
      if (!logText) {
        return;
      }

      const newLowBatterySensors = new Set(this.api.parseBatteryWarnings(logText));

      // Notify devices of battery status changes
      for (const [deviceId, device] of this.registeredBatteryDevices) {
        // Check if sensor name matches any low battery entry (partial match)
        const isLow = this.matchesBatteryWarning(device.sensorName, newLowBatterySensors);
        const wasLow = this.matchesBatteryWarning(device.sensorName, this.lowBatterySensorNames);

        if (wasLow !== isLow) {
          try {
            device.callback(isLow);
            this.log(`Battery status changed for device ${deviceId}: ${isLow ? 'LOW' : 'OK'}`);
          } catch (error) {
            this.error(`Error updating battery status for device ${deviceId}:`, error);
          }
        }
      }

      this.lowBatterySensorNames = newLowBatterySensors;
    } catch (error) {
      this.error('Failed to check battery status:', error);
    }
  }

  /**
   * Check if a sensor name matches any low battery warning
   * Uses partial matching to handle format variations
   */
  private matchesBatteryWarning(sensorName: string, warnings: Set<string>): boolean {
    const normalizedName = sensorName.toLowerCase();
    for (const warning of warnings) {
      const normalizedWarning = warning.toLowerCase();
      // Check if either contains the other (handles name variations)
      if (normalizedWarning.includes(normalizedName) || normalizedName.includes(normalizedWarning)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Enable notifications for all registered resource IDs
   */
  private async enableNotificationsForAllDevices(): Promise<boolean> {
    const resourceIds = [...new Set([...this.registeredDevices.values()].map((d) => d.resourceId))];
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
   * Start the notification loop for real-time updates
   */
  async startNotificationLoop(): Promise<void> {
    if (this.notificationLoopRunning) {
      return;
    }

    if (!this.api.isAuthenticated() || this.registeredDevices.size === 0) {
      return;
    }

    this.notificationLoopRunning = true;
    this.notificationLoopShouldStop = false;
    this.log('Starting notification loop for real-time updates');

    // Enable notifications for all registered resources
    const enabled = await this.enableNotificationsForAllDevices();
    if (!enabled) {
      this.log('Notifications not available, relying on batch polling');
      this.notificationLoopRunning = false;
      return;
    }

    // Run notification loop
    this.runNotificationLoop();
  }

  /**
   * Run the notification loop (long-polling)
   */
  private async runNotificationLoop(): Promise<void> {
    let consecutiveErrors = 0;
    const maxErrors = 5;

    while (!this.notificationLoopShouldStop && this.registeredDevices.size > 0) {
      try {
        // Wait for changes (this blocks until changes occur or timeout)
        const changes = await this.api.waitForChanges();

        if (this.notificationLoopShouldStop) break;

        if (changes && changes.length > 0) {
          consecutiveErrors = 0;
          this.dispatchChangesToDevices(changes);
        } else if (changes === null) {
          // null indicates an error occurred
          consecutiveErrors++;
        } else {
          // Empty array is normal (timeout with no changes)
          consecutiveErrors = 0;
        }
      } catch (error) {
        consecutiveErrors++;
        this.error(`Notification loop error (${consecutiveErrors}/${maxErrors}):`, error);

        if (consecutiveErrors >= maxErrors) {
          this.log('Too many notification errors, triggering reconnection');
          break;
        }

        // Wait before retrying
        await new Promise((resolve) => setTimeout(resolve, 5000));

        // Try to re-enable notifications
        if (!this.notificationLoopShouldStop) {
          await this.enableNotificationsForAllDevices();
        }
      }
    }

    this.notificationLoopRunning = false;
    this.notificationsEnabled = false;
    this.log('Notification loop stopped');

    // Trigger reconnection if we stopped due to errors (not manual stop)
    if (!this.notificationLoopShouldStop && this.currentConfig && this.registeredDevices.size > 0) {
      this.log('Notification loop failed, starting reconnection...');
      this.triggerReconnect();
    }
  }

  /**
   * Dispatch resource changes to registered devices
   */
  private dispatchChangesToDevices(changes: ResourceChange[]): void {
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
    if (this.notificationLoopRunning) {
      this.log('Stopping notification loop');
      this.notificationLoopShouldStop = true;
      // Reset running flag immediately so connect() can start a new loop
      // The old loop will exit on its next iteration when it checks notificationLoopShouldStop
      this.notificationLoopRunning = false;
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

    this.batchPollTimer = this.homey.setInterval(async () => {
      await this.doBatchPoll();
    }, this.batchPollInterval);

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

    // If not authenticated, try to reconnect
    if (!this.api.isAuthenticated()) {
      if (this.currentConfig && !this.reconnectTimer) {
        this.log('Batch poll: not authenticated, triggering reconnection');
        this.triggerReconnect();
      }
      return;
    }

    // Collect all resource IDs
    const resourceIds = [...new Set([...this.registeredDevices.values()].map((d) => d.resourceId))];

    try {
      // Fetch all values in one request
      const values = await this.api.getResourceValues(resourceIds);

      // Check if we got any values back
      if (values.size === 0 && resourceIds.length > 0) {
        this.consecutivePollErrors++;
        this.log(`Batch poll returned no values (${this.consecutivePollErrors}/3)`);

        if (this.consecutivePollErrors >= 3) {
          this.log('Too many empty poll responses, triggering reconnection');
          this.triggerReconnect();
        }
        return;
      }

      // Reset error counter on success
      this.consecutivePollErrors = 0;

      // Dispatch to devices
      for (const [deviceId, device] of this.registeredDevices) {
        const value = values.get(device.resourceId);
        if (value) {
          try {
            device.callback(value);
          } catch (error) {
            this.error(`Error updating device ${deviceId}:`, error);
          }
        }
      }
    } catch (error) {
      this.consecutivePollErrors++;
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
      const device = args.device;
      const brightness = args.brightness / 100; // Convert 0-100 to 0-1
      await device.setCapabilityValue('dim', brightness);
      return true;
    });

    // Pulse resource action
    const pulseResourceAction = this.homey.flow.getActionCard('pulse_resource');
    pulseResourceAction.registerRunListener(async (args) => {
      const resourceId = args.resourceId;
      const duration = args.duration;

      // Waits for an in-flight re-authentication instead of failing fast
      if (!(await this.api.ready())) {
        throw new Error('Not connected to IHC controller');
      }

      return this.api.pulseResource(resourceId, duration);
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

      return this.api.setResourceValue(resourceId, { type: 'integer', value });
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
        if (this.registeredDevices.size > 0 && !this.notificationLoopRunning) {
          this.startNotificationLoop();
        }

        // Start battery checking if we have battery devices
        if (this.registeredBatteryDevices.size > 0 && !this.batteryCheckTimer) {
          this.startBatteryChecking();
        }

        // Re-enable notifications after all devices have finished registering
        // Device onInit() calls happen concurrently, so wait for them to settle
        this.homey.setTimeout(async () => {
          if (this.notificationLoopRunning && this.registeredDevices.size > 0) {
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
   * Trigger reconnection (used internally when connection is lost)
   */
  private triggerReconnect(): void {
    if (this.currentConfig && !this.reconnectTimer) {
      this.log('Triggering reconnection...');
      this.stopNotificationLoop();
      this.stopHealthCheck();
      this.startReconnect(this.currentConfig);
    }
  }

  /**
   * Start reconnection attempts
   */
  startReconnect(config: IhcConfig, intervalMs = 30000): void {
    this.stopReconnect();
    this.currentConfig = config;

    // Try immediately first
    this.connect(config).then((success) => {
      if (!success) {
        this.log(`Reconnect failed, will retry every ${intervalMs / 1000}s`);
        this.reconnectTimer = this.homey.setInterval(async () => {
          this.log('Attempting to reconnect to IHC controller...');
          const connected = await this.connect(config);
          if (connected) {
            this.stopReconnect();
          }
        }, intervalMs);
      }
    }).catch(this.error.bind(this));
  }

  /**
   * Stop reconnection attempts
   */
  stopReconnect(): void {
    if (this.reconnectTimer) {
      this.homey.clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }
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
    if (!this.api.isAuthenticated()) {
      this.log('Health check: not authenticated');
      this.triggerReconnect();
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
    this.stopBatteryChecking();
    this.stopHealthCheck();
  }
}

module.exports = IhcApp;
