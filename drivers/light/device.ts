'use strict';

import Homey from 'homey';
import type { IhcDeviceData, LightSettings, IhcValue } from '../../lib/ihc-types';
import { DEFAULTS } from '../../lib/constants';

class LightDevice extends Homey.Device {
  private pollingTimer: NodeJS.Timeout | null = null;
  private resourceId = 0;
  private dimmable = true;

  async onInit() {
    const data = this.getData() as IhcDeviceData;
    this.resourceId = data.resourceId || this.getSetting('resourceId') || 0;
    this.dimmable = this.getSetting('dimmable') ?? true;

    if (!this.resourceId) {
      this.setUnavailable('Resource ID not configured');
      return;
    }

    // Register capability listeners
    this.registerCapabilityListener('onoff', this.onCapabilityOnOff.bind(this));

    if (this.dimmable && this.hasCapability('dim')) {
      this.registerCapabilityListener('dim', this.onCapabilityDim.bind(this));
    } else if (!this.dimmable && this.hasCapability('dim')) {
      // Remove dim capability if not dimmable
      await this.removeCapability('dim').catch(() => {});
    }

    // Start polling
    this.startPolling();

    // Initial state sync
    await this.syncState();

    this.log(`Light device initialized: ${this.getName()} (resource: ${this.resourceId})`);
  }

  /**
   * Handle on/off capability change
   */
  private async onCapabilityOnOff(value: boolean): Promise<void> {
    const app = this.homey.app as any;

    if (!app.api?.isAuthenticated()) {
      throw new Error('Not connected to IHC controller');
    }

    let success: boolean;

    if (this.dimmable) {
      // For dimmable lights, set 0 or 100
      success = await app.api.setResourceValue(this.resourceId, {
        type: 'integer',
        value: value ? 100 : 0,
      });
    } else {
      // For non-dimmable lights, set boolean
      success = await app.api.setResourceValue(this.resourceId, {
        type: 'boolean',
        value,
      });
    }

    if (!success) {
      throw new Error('Failed to set light state');
    }
  }

  /**
   * Handle dim capability change
   */
  private async onCapabilityDim(value: number): Promise<void> {
    const app = this.homey.app as any;

    if (!app.api?.isAuthenticated()) {
      throw new Error('Not connected to IHC controller');
    }

    // Convert Homey 0-1 to IHC 0-100
    const brightness = Math.round(value * 100);

    const success = await app.api.setResourceValue(this.resourceId, {
      type: 'integer',
      value: brightness,
    });

    if (!success) {
      throw new Error('Failed to set brightness');
    }

    // Also update onoff based on brightness
    await this.setCapabilityValue('onoff', brightness > 0).catch(this.error);
  }

  /**
   * Start polling for state changes
   */
  private startPolling(): void {
    this.stopPolling();

    const interval = (this.getSetting('pollingInterval') || 30) * 1000;

    this.pollingTimer = this.homey.setInterval(async () => {
      await this.syncState();
    }, interval);
  }

  /**
   * Stop polling
   */
  private stopPolling(): void {
    if (this.pollingTimer) {
      this.homey.clearInterval(this.pollingTimer);
      this.pollingTimer = null;
    }
  }

  /**
   * Sync state from IHC controller
   */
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
      await this.updateFromValue(value);
    } catch (error) {
      this.error('Failed to sync state:', error);
      this.setUnavailable('Connection error');
    }
  }

  /**
   * Update capabilities from IHC value
   */
  private async updateFromValue(value: IhcValue): Promise<void> {
    if (value.type === 'integer') {
      const brightness = value.value / 100;
      await this.setCapabilityValue('dim', brightness).catch(this.error);
      await this.setCapabilityValue('onoff', value.value > 0).catch(this.error);
    } else if (value.type === 'boolean') {
      await this.setCapabilityValue('onoff', value.value).catch(this.error);
    }
  }

  /**
   * Called when settings are changed
   */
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

    if (changedKeys.includes('dimmable')) {
      this.dimmable = newSettings.dimmable as boolean;
      if (this.dimmable && !this.hasCapability('dim')) {
        await this.addCapability('dim');
        this.registerCapabilityListener('dim', this.onCapabilityDim.bind(this));
      } else if (!this.dimmable && this.hasCapability('dim')) {
        await this.removeCapability('dim');
      }
    }
  }

  async onDeleted() {
    this.stopPolling();
    this.log(`Light device deleted: ${this.getName()}`);
  }
}

module.exports = LightDevice;
