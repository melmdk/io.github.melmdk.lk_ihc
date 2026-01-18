'use strict';

import Homey from 'homey';
import { IhcProjectParser, groupDevicesByClass, type DiscoveredDevice } from '../../lib/ihc-project';

interface PairSession {
  setHandler(event: string, handler: (...args: any[]) => Promise<any>): void;
  emit(event: string, data?: any): void;
  showView(viewId: string): Promise<void>;
  nextView(): Promise<void>;
}

class SensorDriver extends Homey.Driver {
  async onInit() {
    this.log('Sensor driver initialized');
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
      let discoveredSensors: DiscoveredDevice[] = [];
      try {
        this.log('Discovering sensors from IHC project...');
        const parser = new IhcProjectParser(app.api);
        const allDevices = await parser.discoverDevices();
        const grouped = groupDevicesByClass(allDevices);
        discoveredSensors = grouped.sensor;
        this.log(`Found ${discoveredSensors.length} sensors`);
      } catch (error) {
        this.error('Failed to discover devices:', error);
        throw new Error('Failed to discover devices from IHC project');
      }

      // Return discovered sensors as Homey devices
      return discoveredSensors.map((device) => ({
        name: device.name || `Sensor ${device.ihcId}`,
        data: {
          id: `ihc-sensor-${device.ihcId}`,
          resourceId: device.ihcId,
        },
        settings: {
          resourceId: device.ihcId,
          sensorType: device.measureType || 'temperature',
        },
        store: {
          group: device.group,
          position: device.position,
          note: device.note,
          model: device.model,
        },
      }));
    });
  }

  async onPairListDevices(): Promise<any[]> {
    return [];
  }
}

module.exports = SensorDriver;
