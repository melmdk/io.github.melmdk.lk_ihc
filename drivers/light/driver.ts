'use strict';

import Homey from 'homey';
import { IhcProjectParser, groupDevicesByClass, type DiscoveredDevice } from '../../lib/ihc-project';

interface PairSession {
  setHandler(event: string, handler: (...args: any[]) => Promise<any>): void;
  emit(event: string, data?: any): void;
  showView(viewId: string): Promise<void>;
  nextView(): Promise<void>;
}

interface CredentialsData {
  username: string;
  password: string;
}

class LightDriver extends Homey.Driver {
  private controllerUrl = '';
  private username = '';
  private password = '';
  private discoveredLights: DiscoveredDevice[] = [];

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

        // Discover devices from project
        try {
          this.log('Discovering lights from IHC project...');
          const parser = new IhcProjectParser(app.api);
          const allDevices = await parser.discoverDevices();
          const grouped = groupDevicesByClass(allDevices);
          this.discoveredLights = grouped.light;
          this.log(`Found ${this.discoveredLights.length} lights`);
        } catch (error) {
          this.error('Failed to discover devices:', error);
          this.discoveredLights = [];
        }
      }

      return connected;
    });

    session.setHandler('list_devices', async () => {
      // Return discovered lights as Homey devices
      return this.discoveredLights.map((device) => {
        // Use different icon based on dimmable capability
        const iconPath = device.dimmable !== false ? '/dimmer.svg' : '/relay.svg';

        return {
          name: device.name || `Light ${device.ihcId}`,
          data: {
            id: `ihc-light-${device.ihcId}`,
            resourceId: device.ihcId,
          },
          icon: iconPath,
          settings: {
            resourceId: device.ihcId,
            dimmable: device.dimmable !== false,
          },
          store: {
            group: device.group,
            position: device.position,
            note: device.note,
            model: device.model,
          },
        };
      });
    });

    session.setHandler('showView', async (viewId: string) => {
      if (viewId === 'configure') {
        // Check if we have saved credentials
        this.controllerUrl = this.homey.settings.get('controllerUrl') || '';
        this.username = this.homey.settings.get('username') || '';
        this.password = this.homey.settings.get('password') || '';

        // Auto-login if credentials exist
        if (this.controllerUrl && this.username && this.password) {
          try {
            this.log('Auto-connecting with saved credentials...');
            const app = this.homey.app as any;
            const connected = await app.connect({
              url: this.controllerUrl,
              username: this.username,
              password: this.password,
            });

            if (connected) {
              // Discover devices
              const parser = new IhcProjectParser(app.api);
              const allDevices = await parser.discoverDevices();
              const grouped = groupDevicesByClass(allDevices);
              this.discoveredLights = grouped.light;
              this.log(`Auto-discovered ${this.discoveredLights.length} lights`);

              // Skip login screen and go directly to device list
              await session.showView('list_devices');
            }
          } catch (error) {
            this.log('Auto-connect failed, showing login form:', error);
            // Continue to show login form
          }
        }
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
