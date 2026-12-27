'use strict';

import Homey from 'homey';
import type { IhcValue } from '../../lib/ihc-types';
import { showSignal } from '../../lib/airlink';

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

// Timing constants for press detection
const LONG_PRESS_THRESHOLD = 1000; // 1 second
const DOUBLE_PRESS_WINDOW = 500; // 500ms

class PushButtonDevice extends Homey.Device {
  private buttons: ButtonInfo[] = [];
  private buttonCount = 4;
  private buttonStates: Map<number, boolean> = new Map();

  // Timing tracking for long press and double press
  private longPressTimers: Map<number, NodeJS.Timeout> = new Map();
  private lastPressTime: Map<number, number> = new Map();
  private longPressTriggered: Map<number, boolean> = new Map();

  async onInit() {
    const data = this.getData() as PushButtonData;
    const store = this.getStore();

    this.buttons = store.buttons || [];
    this.buttonCount = this.getSetting('buttonCount') || 4;

    if (this.buttons.length === 0) {
      this.setUnavailable('No buttons configured').catch((error) => this.error('Failed to mark the device unavailable:', error));
      return;
    }

    // Setup capabilities based on button count
    try {
      await this.setupCapabilities();
    } catch (err) {
      this.error('setupCapabilities failed:', err);
    }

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

    app.registerAirlinkDevice(data.id, data.productId, (signal: number) => {
      showSignal(this, signal).catch((error) => this.error('Failed to show the signal:', error));
    });

    // Initial sync (batched with other concurrent device inits via DataLoader). Not awaited:
    // it waits for any login in progress, and a hanging controller must not hold device init.
    this.syncState().catch((error) => this.error('Failed to sync state:', error));

    this.log(`Push button initialized: ${this.getName()} (${this.buttonCount} buttons)`);
  }

  /**
   * Press a button on the controller, as if somebody held it for that long (flow card)
   */
  async pressButton(buttonNumber: number, durationMs: number): Promise<void> {
    const button = this.buttons[buttonNumber - 1];
    if (!button) {
      throw new Error(`This device has no button ${buttonNumber}`);
    }
    await (this.homey.app as any).holdResource(button.ihcId, durationMs);
  }

  /**
   * Setup capabilities based on button count
   */
  private async setupCapabilities(): Promise<void> {
    // Add needed capabilities
    for (let i = 0; i < this.buttonCount; i++) {
      const capability = BUTTON_CAPABILITIES[i];
      if (!this.hasCapability(capability)) {
        await this.addCapability(capability).catch((err) => this.error(`Failed to add ${capability}:`, err));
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
      await this.addCapability('alarm_battery').catch((err) => this.error('Failed to add alarm_battery:', err));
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
        const button = this.buttons[buttonIndex - 1];
        const capability = BUTTON_CAPABILITIES[buttonIndex - 1];
        const state = value.type === 'boolean' ? value.value : null;

        // Mark the device available before any trigger fires (as before), without awaiting yet.
        // A rejection is raised by the await below; this catch only keeps it from going
        // unhandled if the state handling throws first.
        const available = this.setAvailable();
        available.catch(() => undefined);

        // Read and update the state before the first await: a press and its release can
        // arrive in one update, and the app calls this for both without waiting. Reading
        // after an await let both calls see the old state, so the release was missed and
        // the long-press timer kept running.
        if (state !== null) {
          const prevState = this.buttonStates.get(button.ihcId);
          this.buttonStates.set(button.ihcId, state);

          // Press: false/undefined -> true (undefined counts as released for the initial state)
          if (prevState !== true && state) {
            this.handleButtonPress(buttonIndex);
          }

          // Release: true -> false
          if (prevState === true && !state) {
            this.handleButtonRelease(buttonIndex);
          }
        }

        await available;
        if (state !== null) {
          await this.setCapabilityValue(capability, state).catch(this.error);
        }
      } catch (error) {
        this.error(`Failed to handle button ${buttonIndex} update:`, error);
      }
    };
  }

  /**
   * Handle button press event
   */
  private handleButtonPress(buttonIndex: number): void {
    const now = Date.now();
    const lastPress = this.lastPressTime.get(buttonIndex) || 0;
    const timeSinceLastPress = now - lastPress;

    // Clear any existing long press timer
    const existingTimer = this.longPressTimers.get(buttonIndex);
    if (existingTimer) {
      this.homey.clearTimeout(existingTimer);
    }

    // Reset long press triggered flag
    this.longPressTriggered.set(buttonIndex, false);

    // Check for double press (two presses within window)
    if (timeSinceLastPress < DOUBLE_PRESS_WINDOW) {
      this.homey.flow
        .getDeviceTriggerCard('push_button_double_pressed')
        .trigger(this, { button: buttonIndex }, { button: buttonIndex })
        .catch((err) => this.error('Double press flow trigger failed:', err));
      this.log(`Button ${buttonIndex} double pressed`);
      // Clear last press time to prevent triple-press being detected as another double
      this.lastPressTime.set(buttonIndex, 0);
    } else {
      // Record press time for potential double press detection
      this.lastPressTime.set(buttonIndex, now);

      // Fire single press trigger
      this.homey.flow
        .getDeviceTriggerCard('push_button_pressed')
        .trigger(this, { button: buttonIndex }, { button: buttonIndex })
        .catch((err) => this.error('Single press flow trigger failed:', err));
      this.log(`Button ${buttonIndex} pressed`);
    }

    // Start long press timer
    const timer = this.homey.setTimeout(() => {
      this.longPressTriggered.set(buttonIndex, true);
      this.homey.flow
        .getDeviceTriggerCard('push_button_long_pressed')
        .trigger(this, { button: buttonIndex }, { button: buttonIndex })
        .catch((err) => this.error('Long press flow trigger failed:', err));
      this.log(`Button ${buttonIndex} long pressed`);
    }, LONG_PRESS_THRESHOLD);

    this.longPressTimers.set(buttonIndex, timer);
  }

  /**
   * Handle button release event
   */
  private handleButtonRelease(buttonIndex: number): void {
    // Cancel long press timer on release
    const timer = this.longPressTimers.get(buttonIndex);
    if (timer) {
      this.homey.clearTimeout(timer);
      this.longPressTimers.delete(buttonIndex);
    }
  }

  /**
   * Sync state from IHC controller (uses DataLoader for batched requests)
   */
  private async syncState(): Promise<void> {
    const app = this.homey.app as any;

    // Waits for a login in progress instead of showing "Not connected" during a re-auth
    if (!(await app.api?.ready())) {
      this.setUnavailable('Not connected to IHC controller').catch((error) => this.error('Failed to mark the device unavailable:', error));
      return;
    }

    try {
      const activeButtons = this.buttons.slice(0, this.buttonCount);
      const values = await Promise.all(
        activeButtons.map((b) => app.requestResourceValue(b.ihcId)),
      );

      for (let i = 0; i < activeButtons.length; i++) {
        const button = activeButtons[i];
        const capability = BUTTON_CAPABILITIES[i];
        const value = values[i];

        // Only seed a button no update has set yet (syncState runs once, from onInit): an
        // update that arrived while the values were read is newer than the read.
        if (value && value.type === 'boolean' && !this.buttonStates.has(button.ihcId)) {
          this.buttonStates.set(button.ihcId, value.value as boolean);
          await this.setCapabilityValue(capability, value.value as boolean).catch(this.error);
        }
      }

      await this.setAvailable();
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
    if (changedKeys.includes('buttonCount')) {
      this.buttonCount = newSettings.buttonCount as number;
      await this.setupCapabilities();
    }

    if (changedKeys.includes('resetBattery') && newSettings.resetBattery === true) {
      // Clear alarm on device
      await this.setCapabilityValue('alarm_battery', false).catch(this.error);
      this.log(`Battery warning cleared for ${this.getName()}`);

      // Untick the box once the settings are saved: Homey refuses setSettings() while this runs
      this.homey.setTimeout(() => {
        this.setSettings({ resetBattery: false }).catch((error) => this.error('Failed to untick the battery reset:', error));
      }, 0);
    }
  }

  async onDeleted() {
    const app = this.homey.app as any;
    const data = this.getData() as PushButtonData;

    // Clear all long press timers
    for (const timer of this.longPressTimers.values()) {
      this.homey.clearTimeout(timer);
    }
    this.longPressTimers.clear();

    // Unregister all buttons
    for (let i = 0; i < this.buttons.length; i++) {
      app.unregisterDevice(`${data.id}-btn${i + 1}`);
    }

    // Unregister battery monitoring
    app.unregisterBatteryDevice(data.id);
    app.unregisterAirlinkDevice(data.id);

    this.log(`Push button deleted: ${this.getName()}`);
  }
}

module.exports = PushButtonDevice;
