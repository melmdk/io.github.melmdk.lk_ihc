'use strict';

import Homey from 'homey';
import { readyWithin } from '../../lib/connection-check';
import { DEFAULTS } from '../../lib/constants';
import { showSignal } from '../../lib/airlink';
import type { IhcDeviceData, IhcValue } from '../../lib/ihc-types';

class SwitchDevice extends Homey.Device {
  private resourceId = 0;
  private usePulse = false;
  private lastOnState: boolean | null = null;

  async onInit() {
    const data = this.getData() as IhcDeviceData;
    // The setting first: the user can change it, while the data stays as it was at pairing
    this.resourceId = this.getSetting('resourceId') || data.resourceId || 0;
    this.usePulse = this.getSetting('usePulse') ?? false;

    if (!this.resourceId) {
      this.setUnavailable('Resource ID not configured').catch((error) => this.error('Failed to mark the device unavailable:', error));
      return;
    }

    this.registerCapabilityListener('onoff', this.onCapabilityOnOff.bind(this));

    // Register for ongoing updates
    const app = this.homey.app as any;
    app.registerDevice(this.getData().id, this.resourceId, this.onBatchUpdate.bind(this));
    this.registerSignal();

    // Initial sync (batched with other concurrent device inits via DataLoader). Not awaited:
    // it waits for any login in progress, and a hanging controller must not hold device init.
    this.syncState().catch((error) => this.error('Failed to sync state:', error));

    this.log(`Switch device initialized: ${this.getName()} (resource: ${this.resourceId})`);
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
      if (value.type === 'boolean') {
        const isOn = value.value;
        await this.setCapabilityValue('onoff', isOn).catch(this.error);

        // Fire triggers on state change
        if (this.lastOnState !== null && this.lastOnState !== isOn) {
          const triggerCard = isOn ? 'switch_turned_on' : 'switch_turned_off';
          this.homey.flow.getDeviceTriggerCard(triggerCard).trigger(this).catch(this.error);
        }
        this.lastOnState = isOn;
      }
    } catch (error) {
      this.error('Failed to handle batch update:', error);
    }
  }

  private async onCapabilityOnOff(value: boolean): Promise<void> {
    const app = this.homey.app as any;

    // Waits for an in-flight re-authentication instead of failing fast
    if (!(await app.api?.ready())) {
      throw new Error('Not connected to IHC controller');
    }

    let success: boolean;

    if (this.usePulse && value) {
      // Pulse mode: send pulse when turning on
      await app.holdResource(this.resourceId, 100);
      success = true;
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
        this.lastOnState ??= value.value;
        await this.setCapabilityValue('onoff', value.value).catch(this.error);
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
      this.registerSignal();
      // Not awaited: a hanging controller must not hold the save
      this.syncState().catch((error) => this.error('Failed to sync state:', error));
    }

    if (changedKeys.includes('usePulse')) {
      this.usePulse = newSettings.usePulse as boolean;
    }
  }

  async onDeleted() {
    const app = this.homey.app as any;
    app.unregisterDevice(this.getData().id);
    app.unregisterAirlinkDevice(this.getData().id);
    this.log(`Switch device deleted: ${this.getName()}`);
  }
}

module.exports = SwitchDevice;
