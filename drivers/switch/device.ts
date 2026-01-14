'use strict';

import Homey from 'homey';
import type { IhcDeviceData, IhcValue } from '../../lib/ihc-types';

interface SwitchSettings {
  resourceId: number;
  usePulse: boolean;
  pollingInterval: number;
}

class SwitchDevice extends Homey.Device {
  private pollingTimer: NodeJS.Timeout | null = null;
  private resourceId = 0;
  private usePulse = false;

  async onInit() {
    const data = this.getData() as IhcDeviceData;
    this.resourceId = data.resourceId || this.getSetting('resourceId') || 0;
    this.usePulse = this.getSetting('usePulse') ?? false;

    if (!this.resourceId) {
      this.setUnavailable('Resource ID not configured');
      return;
    }

    this.registerCapabilityListener('onoff', this.onCapabilityOnOff.bind(this));

    this.startPolling();
    await this.syncState();

    this.log(`Switch device initialized: ${this.getName()} (resource: ${this.resourceId})`);
  }

  private async onCapabilityOnOff(value: boolean): Promise<void> {
    const app = this.homey.app as any;

    if (!app.api?.isAuthenticated()) {
      throw new Error('Not connected to IHC controller');
    }

    let success: boolean;

    if (this.usePulse && value) {
      // Pulse mode: send pulse when turning on
      success = await app.api.pulseResource(this.resourceId);
    } else {
      success = await app.api.setResourceValue(this.resourceId, {
        type: 'boolean',
        value,
      });
    }

    if (!success) {
      throw new Error('Failed to set switch state');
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
        await this.setCapabilityValue('onoff', value.value).catch(this.error);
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

    if (changedKeys.includes('usePulse')) {
      this.usePulse = newSettings.usePulse as boolean;
    }
  }

  async onDeleted() {
    this.stopPolling();
    this.log(`Switch device deleted: ${this.getName()}`);
  }
}

module.exports = SwitchDevice;
