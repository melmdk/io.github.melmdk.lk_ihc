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

class SwitchDriver extends Homey.Driver {
  private controllerUrl = '';
  private username = '';
  private password = '';
  private discoveredSwitches: DiscoveredDevice[] = [];

  async onInit() {
    this.log('Switch driver initialized');
  }

  async onPair(session: PairSession) {
    session.setHandler('login', async (data: CredentialsData) => {
      this.username = data.username;
      this.password = data.password;

      this.controllerUrl = this.homey.settings.get('controllerUrl') || '';

      if (!this.controllerUrl) {
        throw new Error('Please configure controller URL in app settings first');
      }

      const app = this.homey.app as any;
      const connected = await app.connect({
        url: this.controllerUrl,
        username: this.username,
        password: this.password,
      });

      if (connected) {
        this.homey.settings.set('username', this.username);
        this.homey.settings.set('password', this.password);

        // Discover devices from project
        try {
          this.log('Discovering switches from IHC project...');
          const parser = new IhcProjectParser(app.api);
          const allDevices = await parser.discoverDevices();
          const grouped = groupDevicesByClass(allDevices);
          this.discoveredSwitches = grouped.switch;
          this.log(`Found ${this.discoveredSwitches.length} switches`);
        } catch (error) {
          this.error('Failed to discover devices:', error);
          this.discoveredSwitches = [];
        }
      }

      return connected;
    });

    session.setHandler('list_devices', async () => {
      return this.discoveredSwitches.map((device) => {
        // Use outlet icon for _0x2201, relay icon for wireless relays
        const isOutlet = device.model === '_0x2201';
        const iconPath = isOutlet ? '/outlet.svg' : '/relay.svg';

        return {
          name: device.name || `Switch ${device.ihcId}`,
          data: {
            id: `ihc-switch-${device.ihcId}`,
            resourceId: device.ihcId,
          },
          icon: iconPath,
          settings: {
            resourceId: device.ihcId,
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
              this.discoveredSwitches = grouped.switch;
              this.log(`Auto-discovered ${this.discoveredSwitches.length} switches`);

              // Skip login screen and go directly to device list
              await session.showView('list_devices');
            }
          } catch (error) {
            this.log('Auto-connect failed, showing login form:', error);
          }
        }
      }
    });
  }

  async onPairListDevices(): Promise<any[]> {
    return [];
  }
}

module.exports = SwitchDriver;
