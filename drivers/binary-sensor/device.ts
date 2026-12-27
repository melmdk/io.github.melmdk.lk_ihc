'use strict';

import Homey from 'homey';
import { readyWithin } from '../../lib/connection-check';
import { DEFAULTS } from '../../lib/constants';
import type { IhcDeviceData, IhcValue } from '../../lib/ihc-types';

type SensorType = 'contact' | 'motion' | 'smoke' | 'water' | 'generic' | 'button';

const CAPABILITY_MAP: Record<SensorType, string> = {
  contact: 'alarm_contact',
  motion: 'alarm_motion',
  smoke: 'alarm_smoke',
  water: 'alarm_water',
  generic: 'alarm_generic',
  button: 'alarm_generic', // Push buttons use generic alarm
};

/** Types the project discovery stored under another name in versions up to 0.9.7 */
const TYPE_ALIASES: Record<string, SensorType> = { moisture: 'water', light: 'generic' };

function sensorTypeOf(setting: string | undefined): SensorType {
  if (!setting) return 'contact';
  return TYPE_ALIASES[setting] ?? (setting as SensorType);
}

class BinarySensorDevice extends Homey.Device {
  private resourceId = 0;
  private sensorType: SensorType = 'contact';
  private inverting = false;
  private lastState: boolean | null = null;

  async onInit() {
    const data = this.getData() as IhcDeviceData;
    // The setting first: the user can change it, while the data stays as it was at pairing
    this.resourceId = this.getSetting('resourceId') || data.resourceId || 0;
    this.sensorType = sensorTypeOf(this.getSetting('sensorType'));
    this.inverting = this.getSetting('inverting') ?? false;

    if (!this.resourceId) {
      this.setUnavailable('Resource ID not configured').catch((error) => this.error('Failed to mark the device unavailable:', error));
      return;
    }

    // Ensure correct capability for sensor type
    await this.setupCapability();

    // Register for ongoing updates
    const app = this.homey.app as any;
    app.registerDevice(this.getData().id, this.resourceId, this.onBatchUpdate.bind(this));

    // Initial sync (batched with other concurrent device inits via DataLoader). Not awaited:
    // it waits for any login in progress, and a hanging controller must not hold device init.
    this.syncState().catch((error) => this.error('Failed to sync state:', error));

    this.log(`Binary sensor initialized: ${this.getName()} (resource: ${this.resourceId}, type: ${this.sensorType})`);
  }

  /**
   * Handle batch update from app
   */
  private async onBatchUpdate(value: IhcValue): Promise<void> {
    try {
      await this.setAvailable();
      if (value.type === 'boolean') {
        let state = value.value;
        if (this.inverting) {
          state = !state;
        }
        const capability = CAPABILITY_MAP[this.sensorType];
        await this.setCapabilityValue(capability, state).catch(this.error);

        // Fire triggers on state change
        if (this.lastState !== null && this.lastState !== state) {
          const triggerCard = state ? 'binary_sensor_triggered' : 'binary_sensor_cleared';
          this.homey.flow.getDeviceTriggerCard(triggerCard).trigger(this).catch(this.error);
        }
        this.lastState = state;
      }
    } catch (error) {
      this.error('Failed to handle batch update:', error);
    }
  }

  /**
   * Setup the correct capability for the sensor type
   */
  private async setupCapability(): Promise<void> {
    const targetCapability = CAPABILITY_MAP[this.sensorType];

    // Remove other alarm capabilities
    for (const capability of new Set(Object.values(CAPABILITY_MAP))) {
      if (capability !== targetCapability && this.hasCapability(capability)) {
        await this.removeCapability(capability).catch(() => {});
      }
    }

    // Add target capability if missing
    if (!this.hasCapability(targetCapability)) {
      await this.addCapability(targetCapability).catch(this.error);
    }
  }

  /**
   * Sync state from IHC controller
   */
  private async syncState(): Promise<void> {
    const app = this.homey.app as any;

    // Waits for a login in progress instead of showing "Not connected" during a re-auth
    if (!(await app.api?.ready())) {
      this.setUnavailable('Not connected to IHC controller').catch((error) => this.error('Failed to mark the device unavailable:', error));
      return;
    }

    try {
      const value = await app.requestResourceValue(this.resourceId);

      if (value === null) {
        this.setUnavailable('Failed to read resource value').catch((error) => this.error('Failed to mark the device unavailable:', error));
        return;
      }

      await this.setAvailable();

      if (value.type === 'boolean') {
        let state = value.value;
        if (this.inverting) {
          state = !state;
        }

        this.lastState ??= state;
        const capability = CAPABILITY_MAP[this.sensorType];
        await this.setCapabilityValue(capability, state).catch(this.error);
      }
    } catch (error) {
      this.error('Failed to sync state:', error);
      this.setUnavailable('Connection error').catch((error) => this.error('Failed to mark the device unavailable:', error));
    }
  }

  async onSettings({ newSettings, changedKeys }: {
    oldSettings: { [key: string]: boolean | string | number | undefined | null };
    newSettings: { [key: string]: boolean | string | number | undefined | null };
    changedKeys: string[];
  }): Promise<string | void> {
    if (changedKeys.includes('resourceId')) {
      const app = this.homey.app as any;
      const newResourceId = newSettings.resourceId as number;

      // Validate resource ID exists on controller, after any login in progress but waiting
      // at most 10 s: when the controller hangs, the check is skipped as when not connected
      if (await readyWithin(app.api, DEFAULTS.SETTINGS_READY_TIMEOUT, this.homey)) {
        const isValid = await app.api.validateResourceId(newResourceId);
        if (!isValid) {
          throw new Error(`Resource ID ${newResourceId} not found on controller`);
        }
      }

      // Re-register with new resource ID
      app.unregisterDevice(this.getData().id);
      this.resourceId = newResourceId;
      app.registerDevice(this.getData().id, this.resourceId, this.onBatchUpdate.bind(this));
      // Not awaited: a hanging controller must not hold the save
      this.syncState().catch((error) => this.error('Failed to sync state:', error));
    }

    if (changedKeys.includes('sensorType')) {
      this.sensorType = sensorTypeOf(newSettings.sensorType as string);
      await this.setupCapability();
      // Not awaited: a hanging controller must not hold the save
      this.syncState().catch((error) => this.error('Failed to sync state:', error));
    }

    if (changedKeys.includes('inverting')) {
      this.inverting = newSettings.inverting as boolean;
      // Not awaited: a hanging controller must not hold the save
      this.syncState().catch((error) => this.error('Failed to sync state:', error));
    }
  }

  async onDeleted() {
    const app = this.homey.app as any;
    app.unregisterDevice(this.getData().id);
    this.log(`Binary sensor deleted: ${this.getName()}`);
  }
}

module.exports = BinarySensorDevice;
