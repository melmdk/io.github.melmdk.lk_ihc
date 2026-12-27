'use strict';

import Homey from 'homey';
import { readyWithin } from '../../lib/connection-check';
import { DEFAULTS } from '../../lib/constants';
import type { IhcDeviceData, IhcValue } from '../../lib/ihc-types';

type SensorType = 'temperature' | 'humidity' | 'luminance';

const CAPABILITY_MAP: Record<SensorType, string> = {
  temperature: 'measure_temperature',
  humidity: 'measure_humidity',
  luminance: 'measure_luminance',
};

class SensorDevice extends Homey.Device {
  private resourceId = 0;
  private sensorType: SensorType = 'temperature';

  async onInit() {
    const data = this.getData() as IhcDeviceData;
    // The setting first: the user can change it, while the data stays as it was at pairing
    this.resourceId = this.getSetting('resourceId') || data.resourceId || 0;
    this.sensorType = this.getSetting('sensorType') || 'temperature';

    if (!this.resourceId) {
      this.setUnavailable('Resource ID not configured').catch((error) => this.error('Failed to mark the device unavailable:', error));
      return;
    }

    await this.setupCapability();

    // Register for ongoing updates
    const app = this.homey.app as any;
    app.registerDevice(this.getData().id, this.resourceId, this.onBatchUpdate.bind(this));

    // Initial sync (batched with other concurrent device inits via DataLoader). Not awaited:
    // it waits for any login in progress, and a hanging controller must not hold device init.
    this.syncState().catch((error) => this.error('Failed to sync state:', error));

    this.log(`Sensor initialized: ${this.getName()} (resource: ${this.resourceId}, type: ${this.sensorType})`);
  }

  /**
   * Handle batch update from app
   */
  private async onBatchUpdate(value: IhcValue): Promise<void> {
    try {
      await this.setAvailable();
      await this.updateFromValue(value);
    } catch (error) {
      this.error('Failed to handle batch update:', error);
    }
  }

  /**
   * Update capability from IHC value
   */
  private async updateFromValue(value: IhcValue): Promise<void> {
    let numericValue: number;

    if (value.type === 'float') {
      numericValue = value.value;
    } else if (value.type === 'integer') {
      numericValue = value.value;
    } else {
      this.error('Unexpected value type for sensor:', value.type);
      return;
    }

    // Round to reasonable precision
    if (this.sensorType === 'temperature') {
      numericValue = Math.round(numericValue * 10) / 10;
    } else if (this.sensorType === 'humidity') {
      numericValue = Math.round(numericValue);
    } else if (this.sensorType === 'luminance') {
      numericValue = Math.round(numericValue);
    }

    const capability = CAPABILITY_MAP[this.sensorType];
    await this.setCapabilityValue(capability, numericValue).catch(this.error);
  }

  /**
   * Setup the correct capability for the sensor type
   */
  private async setupCapability(): Promise<void> {
    const targetCapability = CAPABILITY_MAP[this.sensorType];

    // Remove other measure capabilities
    for (const [type, capability] of Object.entries(CAPABILITY_MAP)) {
      if (type !== this.sensorType && this.hasCapability(capability)) {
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
      await this.updateFromValue(value);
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
      this.sensorType = newSettings.sensorType as SensorType;
      await this.setupCapability();
      // Not awaited: a hanging controller must not hold the save
      this.syncState().catch((error) => this.error('Failed to sync state:', error));
    }
  }

  async onDeleted() {
    const app = this.homey.app as any;
    app.unregisterDevice(this.getData().id);
    this.log(`Sensor deleted: ${this.getName()}`);
  }
}

module.exports = SensorDevice;
