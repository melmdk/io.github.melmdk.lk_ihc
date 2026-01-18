'use strict';

import Homey from 'homey';
import { IhcProjectParser, groupDevicesByClass, type DiscoveredDevice } from '../../lib/ihc-project';

interface PairSession {
  setHandler(event: string, handler: (...args: any[]) => Promise<any>): void;
  emit(event: string, data?: any): void;
  showView(viewId: string): Promise<void>;
  nextView(): Promise<void>;
}

class LightDriver extends Homey.Driver {
  async onInit() {
    this.log('Light driver initialized');
  }

  async onPair(session: PairSession) {
    session.setHandler('list_devices', async () => {
      // Get saved credentials from app settings
      const controllerUrl = this.homey.settings.get('controllerUrl') || '';
      const username = this.homey.settings.get('username') || '';
      const password = this.homey.settings.get('password') || '';

      if (!controllerUrl || !username || !password) {
        throw new Error('Please configure the IHC controller connection in app settings first');
      }

      // Connect to controller
      const app = this.homey.app as any;
      const connected = await app.connect({
        url: controllerUrl,
        username,
        password,
      });

      if (!connected) {
        throw new Error('Failed to connect to IHC controller. Please check your settings.');
      }

      // Discover devices from project
      let discoveredLights: DiscoveredDevice[] = [];
      try {
        this.log('Discovering lights from IHC project...');
        const parser = new IhcProjectParser(app.api);
        const allDevices = await parser.discoverDevices();
        const grouped = groupDevicesByClass(allDevices);
        discoveredLights = grouped.light;
        this.log(`Found ${discoveredLights.length} lights`);
      } catch (error) {
        this.error('Failed to discover devices:', error);
        throw new Error('Failed to discover devices from IHC project');
      }

      // Return discovered lights as Homey devices
      return discoveredLights.map((device) => {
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
  }

  /**
   * Called when user manually adds a device
   */
  async onPairListDevices(): Promise<any[]> {
    return [];
  }
}

module.exports = LightDriver;
