'use strict';

import Homey from 'homey';
import { readyWithin } from '../../lib/connection-check';
import { DEFAULTS } from '../../lib/constants';
import { showSignal } from '../../lib/airlink';
import type { IhcDeviceData, IhcValue } from '../../lib/ihc-types';

class LightDevice extends Homey.Device {
  private resourceId = 0;
  private dimmable = true;
  private lastOnState: boolean | null = null;

  async onInit() {
    const data = this.getData() as IhcDeviceData;
    // The setting first: the user can change it, while the data stays as it was at pairing
    this.resourceId = this.getSetting('resourceId') || data.resourceId || 0;
    this.dimmable = this.getSetting('dimmable') ?? true;

    if (!this.resourceId) {
      this.setUnavailable('Resource ID not configured').catch((error) => this.error('Failed to mark the device unavailable:', error));
      return;
    }

    if (!this.dimmable && this.hasCapability('dim')) {
      // Remove dim capability if not dimmable
      await this.removeCapability('dim').catch(() => {});
    }
    this.registerListeners();

    // Register for ongoing updates
    const app = this.homey.app as any;
    app.registerDevice(this.getData().id, this.resourceId, this.onBatchUpdate.bind(this));
    this.registerSignal();

    // Initial sync (batched with other concurrent device inits via DataLoader). Not awaited:
    // it waits for any login in progress, and a hanging controller must not hold device init.
    this.syncState().catch((error) => this.error('Failed to sync state:', error));

    this.log(`Light device initialized: ${this.getName()} (resource: ${this.resourceId})`);
  }

  /** Show the signal strength, for a wireless device */
  private registerSignal(): void {
    (this.homey.app as any).registerAirlinkDevice(this.getData().id, this.resourceId, (signal: number) => {
      showSignal(this, signal).catch((error) => this.error('Failed to show the signal:', error));
    });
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
   * Listen for on/off and level requests.
   *
   * Moving the slider of a light that is off makes Homey request onoff and dim together.
   * Handled apart, "on" writes 100 and races the chosen level, so they are taken as one.
   */
  private registerListeners(): void {
    if (this.dimmable && this.hasCapability('dim')) {
      this.registerMultipleCapabilityListener(['onoff', 'dim'], async ({ onoff, dim }) => {
        if (typeof dim === 'number' && onoff !== false) {
          await this.onCapabilityDim(dim);
        } else {
          await this.onCapabilityOnOff(onoff === true);
        }
      });
    } else {
      this.registerCapabilityListener('onoff', this.onCapabilityOnOff.bind(this));
    }
  }

  /**
   * Handle on/off capability change
   */
  private async onCapabilityOnOff(value: boolean): Promise<void> {
    const app = this.homey.app as any;

    // Waits for an in-flight re-authentication instead of failing fast
    if (!(await app.api?.ready())) {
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

    // Waits for an in-flight re-authentication instead of failing fast
    if (!(await app.api?.ready())) {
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
   * Set the brightness (0-100) from a flow card, the same way the slider does.
   * setCapabilityValue() alone would only change the value shown in Homey.
   */
  async setBrightness(percent: number): Promise<void> {
    if (!this.dimmable) {
      throw new Error('This light cannot be dimmed');
    }
    await this.triggerCapabilityListener('dim', percent / 100);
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

  /**
   * Update capabilities from IHC value
   */
  private async updateFromValue(value: IhcValue): Promise<void> {
    let isOn: boolean;

    if (value.type === 'integer') {
      const brightness = value.value / 100;
      isOn = value.value > 0;
      await this.setCapabilityValue('dim', brightness).catch(this.error);
      await this.setCapabilityValue('onoff', isOn).catch(this.error);
    } else if (value.type === 'boolean') {
      isOn = value.value;
      await this.setCapabilityValue('onoff', isOn).catch(this.error);
    } else {
      return;
    }

    // Fire triggers on state change
    if (this.lastOnState !== null && this.lastOnState !== isOn) {
      const triggerCard = isOn ? 'light_turned_on' : 'light_turned_off';
      this.homey.flow.getDeviceTriggerCard(triggerCard).trigger(this).catch(this.error);
    }
    this.lastOnState = isOn;
  }

  /**
   * Called when settings are changed
   */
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
      this.registerSignal();
      // Not awaited: a hanging controller must not hold the save
      this.syncState().catch((error) => this.error('Failed to sync state:', error));
    }

    if (changedKeys.includes('dimmable')) {
      this.dimmable = newSettings.dimmable as boolean;
      if (this.dimmable && !this.hasCapability('dim')) {
        await this.addCapability('dim');
      } else if (!this.dimmable && this.hasCapability('dim')) {
        await this.removeCapability('dim');
      }
      this.registerListeners();
    }
  }

  async onDeleted() {
    const app = this.homey.app as any;
    app.unregisterDevice(this.getData().id);
    app.unregisterAirlinkDevice(this.getData().id);
    this.log(`Light device deleted: ${this.getName()}`);
  }
}

module.exports = LightDevice;
