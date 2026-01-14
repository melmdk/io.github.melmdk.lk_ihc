'use strict';

import Homey from 'homey';
import type { IhcDeviceData, BinarySensorSettings, IhcValue } from '../../lib/ihc-types';

type SensorType = 'contact' | 'motion' | 'smoke' | 'water' | 'generic';

const CAPABILITY_MAP: Record<SensorType, string> = {
  contact: 'alarm_contact',
  motion: 'alarm_motion',
  smoke: 'alarm_smoke',
  water: 'alarm_water',
  generic: 'alarm_generic',
};

class BinarySensorDevice extends Homey.Device {
  private pollingTimer: NodeJS.Timeout | null = null;
  private resourceId = 0;
  private sensorType: SensorType = 'contact';
  private inverting = false;

  async onInit() {
    const data = this.getData() as IhcDeviceData;
    this.resourceId = data.resourceId || this.getSetting('resourceId') || 0;
    this.sensorType = this.getSetting('sensorType') || 'contact';
    this.inverting = this.getSetting('inverting') ?? false;

    if (!this.resourceId) {
      this.setUnavailable('Resource ID not configured');
      return;
    }

    // Ensure correct capability for sensor type
    await this.setupCapability();

    this.startPolling();
    await this.syncState();

    this.log(`Binary sensor initialized: ${this.getName()} (resource: ${this.resourceId}, type: ${this.sensorType})`);
  }

  /**
   * Setup the correct capability for the sensor type
   */
  private async setupCapability(): Promise<void> {
    const targetCapability = CAPABILITY_MAP[this.sensorType];

    // Remove other alarm capabilities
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

      if (value.type === 'boolean') {
        let state = value.value;
        if (this.inverting) {
          state = !state;
        }

        const capability = CAPABILITY_MAP[this.sensorType];
        await this.setCapabilityValue(capability, state).catch(this.error);
      }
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

    if (changedKeys.includes('inverting')) {
      this.inverting = newSettings.inverting as boolean;
      await this.syncState();
    }
  }

  async onDeleted() {
    this.stopPolling();
    this.log(`Binary sensor deleted: ${this.getName()}`);
  }
}

module.exports = BinarySensorDevice;
