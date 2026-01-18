'use strict';

import Homey from 'homey';
import { IhcProjectParser, groupDevicesByClass, type DiscoveredDevice } from '../../lib/ihc-project';

interface PairSession {
  setHandler(event: string, handler: (...args: any[]) => Promise<any>): void;
  emit(event: string, data?: any): void;
  showView(viewId: string): Promise<void>;
  nextView(): Promise<void>;
}

class SwitchDriver extends Homey.Driver {
  async onInit() {
    this.log('Switch driver initialized');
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
      let discoveredSwitches: DiscoveredDevice[] = [];
      try {
        this.log('Discovering switches from IHC project...');
        const parser = new IhcProjectParser(app.api);
        const allDevices = await parser.discoverDevices();
        const grouped = groupDevicesByClass(allDevices);
        discoveredSwitches = grouped.switch;
        this.log(`Found ${discoveredSwitches.length} switches`);
      } catch (error) {
        this.error('Failed to discover devices:', error);
        throw new Error('Failed to discover devices from IHC project');
      }

      // Return discovered switches as Homey devices
      return discoveredSwitches.map((device) => {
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
  }

  async onPairListDevices(): Promise<any[]> {
    return [];
  }
}

module.exports = SwitchDriver;
