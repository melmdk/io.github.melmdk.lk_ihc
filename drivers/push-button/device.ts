'use strict';

import Homey from 'homey';
import type { IhcValue } from '../../lib/ihc-types';

interface ButtonInfo {
  ihcId: number;
  name: string;
}

interface PushButtonData {
  id: string;
  productId: number;
}

const BUTTON_CAPABILITIES = [
  'button_btn1',
  'button_btn2',
  'button_btn3',
  'button_btn4',
  'button_btn5',
  'button_btn6',
];

class PushButtonDevice extends Homey.Device {
  private buttons: ButtonInfo[] = [];
  private buttonCount = 4;
  private buttonStates: Map<number, boolean> = new Map();

  async onInit() {
    const data = this.getData() as PushButtonData;
    const store = this.getStore();

    this.buttons = store.buttons || [];
    this.buttonCount = this.getSetting('buttonCount') || 4;

    if (this.buttons.length === 0) {
      this.setUnavailable('No buttons configured');
      return;
    }

    // Setup capabilities based on button count
    await this.setupCapabilities();

    // Register for updates from each button
    const app = this.homey.app as any;
    for (let i = 0; i < this.buttons.length && i < this.buttonCount; i++) {
      const button = this.buttons[i];
      const buttonIndex = i + 1;

      app.registerDevice(
        `${data.id}-btn${buttonIndex}`,
        button.ihcId,
        this.createButtonCallback(buttonIndex),
      );
    }

    // Register for battery updates using IHC log name format
    const ihcName = store.ihcName || this.getName();
    app.registerBatteryDevice(data.id, ihcName, this.onBatteryUpdate.bind(this));

    // Initial sync
    await this.syncState();

    this.log(`Push button initialized: ${this.getName()} (${this.buttonCount} buttons)`);
  }

  /**
   * Setup capabilities based on button count
   */
  private async setupCapabilities(): Promise<void> {
    // Add needed capabilities
    for (let i = 0; i < this.buttonCount; i++) {
      const capability = BUTTON_CAPABILITIES[i];
      if (!this.hasCapability(capability)) {
        await this.addCapability(capability).catch(this.error);
      }
    }

    // Remove extra capabilities
    for (let i = this.buttonCount; i < 6; i++) {
      const capability = BUTTON_CAPABILITIES[i];
      if (this.hasCapability(capability)) {
        await this.removeCapability(capability).catch(() => {});
      }
    }

    // Ensure alarm_battery is present
    if (!this.hasCapability('alarm_battery')) {
      await this.addCapability('alarm_battery').catch(this.error);
    }
  }

  /**
   * Handle battery status update
   */
  private async onBatteryUpdate(lowBattery: boolean): Promise<void> {
    try {
      await this.setCapabilityValue('alarm_battery', lowBattery).catch(this.error);
      if (lowBattery) {
        this.log(`Battery low warning for ${this.getName()}`);
      }
    } catch (error) {
      this.error('Failed to update battery status:', error);
    }
  }

  /**
   * Create callback for button updates
   */
  private createButtonCallback(buttonIndex: number): (value: IhcValue) => Promise<void> {
    return async (value: IhcValue) => {
      try {
        await this.setAvailable();

        if (value.type === 'boolean') {
          const state = value.value;
          const capability = BUTTON_CAPABILITIES[buttonIndex - 1];

          // Get previous state
          const button = this.buttons[buttonIndex - 1];
          const prevState = this.buttonStates.get(button.ihcId);

          // Update state
          await this.setCapabilityValue(capability, state).catch(this.error);
          this.buttonStates.set(button.ihcId, state);

          // Fire trigger on button press (false -> true transition)
          if (prevState === false && state === true) {
            this.homey.flow
              .getDeviceTriggerCard('push_button_pressed')
              .trigger(this, { button: buttonIndex })
              .catch(this.error);
          }
        }
      } catch (error) {
        this.error(`Failed to handle button ${buttonIndex} update:`, error);
      }
    };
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
      for (let i = 0; i < this.buttons.length && i < this.buttonCount; i++) {
        const button = this.buttons[i];
        const capability = BUTTON_CAPABILITIES[i];

        const value = await app.api.getResourceValue(button.ihcId);
        if (value && value.type === 'boolean') {
          await this.setCapabilityValue(capability, value.value).catch(this.error);
          this.buttonStates.set(button.ihcId, value.value);
        }
      }

      await this.setAvailable();
    } catch (error) {
      this.error('Failed to sync state:', error);
      this.setUnavailable('Connection error');
    }
  }

  async onSettings({ newSettings, changedKeys }: {
    oldSettings: { [key: string]: boolean | string | number | undefined | null };
    newSettings: { [key: string]: boolean | string | number | undefined | null };
    changedKeys: string[];
  }): Promise<string | void> {
    if (changedKeys.includes('buttonCount')) {
      this.buttonCount = newSettings.buttonCount as number;
      await this.setupCapabilities();
    }
  }

  async onDeleted() {
    const app = this.homey.app as any;
    const data = this.getData() as PushButtonData;

    // Unregister all buttons
    for (let i = 0; i < this.buttons.length; i++) {
      app.unregisterDevice(`${data.id}-btn${i + 1}`);
    }

    // Unregister battery monitoring
    app.unregisterBatteryDevice(data.id);

    this.log(`Push button deleted: ${this.getName()}`);
  }
}

module.exports = PushButtonDevice;
