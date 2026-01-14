'use strict';

import Homey from 'homey';
import type { IhcDeviceData } from '../../lib/ihc-types';

interface PairSession {
  setHandler(event: string, handler: (...args: any[]) => Promise<any>): void;
  emit(event: string, data?: any): void;
}

interface CredentialsData {
  username: string;
  password: string;
}

class LightDriver extends Homey.Driver {
  private controllerUrl = '';
  private username = '';
  private password = '';

  async onInit() {
    this.log('Light driver initialized');
  }

  async onPair(session: PairSession) {
    session.setHandler('login', async (data: CredentialsData) => {
      this.username = data.username;
      this.password = data.password;

      // Get controller URL from app settings or prompt
      this.controllerUrl = this.homey.settings.get('controllerUrl') || '';

      if (!this.controllerUrl) {
        // For now, we'll use a default - in production this should be configurable
        throw new Error('Please configure controller URL in app settings first');
      }

      // Test connection
      const app = this.homey.app as any;
      const connected = await app.connect({
        url: this.controllerUrl,
        username: this.username,
        password: this.password,
      });

      if (connected) {
        // Save credentials for future use
        this.homey.settings.set('username', this.username);
        this.homey.settings.set('password', this.password);
      }

      return connected;
    });

    session.setHandler('list_devices', async () => {
      // For manual setup, return an empty list and let user add via "Add manually"
      // In future, this could parse IHC project and discover devices
      return [];
    });

    session.setHandler('showView', async (viewId: string) => {
      if (viewId === 'configure') {
        // Check if we have saved credentials
        this.controllerUrl = this.homey.settings.get('controllerUrl') || '';
        this.username = this.homey.settings.get('username') || '';
        this.password = this.homey.settings.get('password') || '';
      }
    });
  }

  /**
   * Called when user manually adds a device
   */
  async onPairListDevices(): Promise<any[]> {
    return [];
  }
}

module.exports = LightDriver;
