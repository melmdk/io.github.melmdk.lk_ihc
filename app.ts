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
