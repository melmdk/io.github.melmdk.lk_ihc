'use strict';

import Homey from 'homey';
import type { IhcDeviceData, SensorSettings, IhcValue } from '../../lib/ihc-types';

type SensorType = 'temperature' | 'humidity' | 'luminance';

const CAPABILITY_MAP: Record<SensorType, string> = {
  temperature: 'measure_temperature',
  humidity: 'measure_humidity',
  luminance: 'measure_luminance',
};

class SensorDevice extends Homey.Device {
  private pollingTimer: NodeJS.Timeout | null = null;
  private resourceId = 0;
  private sensorType: SensorType = 'temperature';

  async onInit() {
    const data = this.getData() as IhcDeviceData;
    this.resourceId = data.resourceId || this.getSetting('resourceId') || 0;
    this.sensorType = this.getSetting('sensorType') || 'temperature';

    if (!this.resourceId) {
      this.setUnavailable('Resource ID not configured');
      return;
    }

    await this.setupCapability();

    this.startPolling();
    await this.syncState();

    this.log(`Sensor initialized: ${this.getName()} (resource: ${this.resourceId}, type: ${this.sensorType})`);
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

  private startPolling(): void {
    this.stopPolling();
    const interval = (this.getSetting('pollingInterval') || 30) * 1000;

    this.pollingTimer = this.homey.setInterval(async () => {
      await this.syncState();
    }, interval);
  }

  private stopPolling(): void {
    if (this.pollingTimer) {
      this.homey.clearInterval(this.pollingTimer);
      this.pollingTimer = null;
    }
  }

  private async syncState(): Promise<void> {
    const app = this.homey.app as any;

    if (!app.api?.isAuthenticated()) {
      this.setUnavailable('Not connected to IHC controller');
      return;
    }

    try {
      const value = await app.api.getResourceValue(this.resourceId);

      if (value === null) {
        this.setUnavailable('Failed to read resource value');
        return;
      }

      await this.setAvailable();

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
    } catch (error) {
      this.error('Failed to sync state:', error);
      this.setUnavailable('Connection error');
    }
  }

  async onSettings({ oldSettings, newSettings, changedKeys }: {
    oldSettings: { [key: string]: boolean | string | number | undefined | null };
    newSettings: { [key: string]: boolean | string | number | undefined | null };
    changedKeys: string[];
  }): Promise<string | void> {
    if (changedKeys.includes('pollingInterval')) {
      this.startPolling();
    }

    if (changedKeys.includes('resourceId')) {
      this.resourceId = newSettings.resourceId as number;
      await this.syncState();
    }

    if (changedKeys.includes('sensorType')) {
      this.sensorType = newSettings.sensorType as SensorType;
      await this.setupCapability();
      await this.syncState();
    }
  }

  async onDeleted() {
    this.stopPolling();
    this.log(`Sensor deleted: ${this.getName()}`);
  }
}

module.exports = SensorDevice;
