'use strict';

import Homey from 'homey';
import { IhcApi } from './lib/ihc-api';
import type { IhcConfig } from './lib/ihc-types';

class IhcApp extends Homey.App {
  public api!: IhcApi;
  private reconnectTimer: NodeJS.Timeout | null = null;

  async onInit() {
    this.api = new IhcApi();
    this.log('LK IHC Control app initialized');

    // Register flow card actions
    this.registerFlowActions();
  }

  /**
   * Register flow card action handlers
   */
  private registerFlowActions(): void {
    // Set brightness action
    const setBrightnessAction = this.homey.flow.getActionCard('set_brightness');
    setBrightnessAction.registerRunListener(async (args) => {
      const device = args.device;
      const brightness = args.brightness / 100; // Convert 0-100 to 0-1
      await device.setCapabilityValue('dim', brightness);
      return true;
    });

    // Pulse resource action
    const pulseResourceAction = this.homey.flow.getActionCard('pulse_resource');
    pulseResourceAction.registerRunListener(async (args) => {
      const resourceId = args.resourceId;
      const duration = args.duration;

      if (!this.api.isAuthenticated()) {
        throw new Error('Not connected to IHC controller');
      }

      return this.api.pulseResource(resourceId, duration);
    });

    // Set resource value action
    const setResourceValueAction = this.homey.flow.getActionCard('set_resource_value');
    setResourceValueAction.registerRunListener(async (args) => {
      const resourceId = args.resourceId;
      const value = args.value;

      if (!this.api.isAuthenticated()) {
        throw new Error('Not connected to IHC controller');
      }

      return this.api.setResourceValue(resourceId, { type: 'integer', value });
    });

    this.log('Flow actions registered');
  }

  /**
   * Configure and connect to IHC controller
   */
  async connect(config: IhcConfig): Promise<boolean> {
    this.api.configure(config);

    try {
      const success = await this.api.authenticate();
      if (success) {
        this.log(`Connected to IHC controller at ${config.url}`);
        this.stopReconnect();
      }
      return success;
    } catch (error) {
      this.error('Failed to connect to IHC controller:', error);
      return false;
    }
  }

  /**
   * Start reconnection attempts
   */
  startReconnect(config: IhcConfig, intervalMs = 30000): void {
    this.stopReconnect();
    this.reconnectTimer = this.homey.setInterval(async () => {
      this.log('Attempting to reconnect to IHC controller...');
      const success = await this.connect(config);
      if (success) {
        this.stopReconnect();
        this.homey.emit('ihc:connected');
      }
    }, intervalMs);
  }

  /**
   * Stop reconnection attempts
   */
  stopReconnect(): void {
    if (this.reconnectTimer) {
      this.homey.clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  async onUninit() {
    this.stopReconnect();
  }
}

module.exports = IhcApp;
