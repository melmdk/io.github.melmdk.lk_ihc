'use strict';

import Homey from 'homey';
import { IhcProjectParser, groupDevicesByClass, type DiscoveredDevice } from '../../lib/ihc-project';

interface PairSession {
  setHandler(event: string, handler: (...args: any[]) => Promise<any>): void;
  emit(event: string, data?: any): void;
}

interface CredentialsData {
  username: string;
  password: string;
}

class BinarySensorDriver extends Homey.Driver {
  private controllerUrl = '';
  private username = '';
  private password = '';
  private discoveredSensors: DiscoveredDevice[] = [];

  async onInit() {
    this.log('Binary sensor driver initialized');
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
          this.log('Discovering binary sensors from IHC project...');
          const parser = new IhcProjectParser(app.api);
          const allDevices = await parser.discoverDevices();
          const grouped = groupDevicesByClass(allDevices);
          this.discoveredSensors = grouped.binary_sensor;
          this.log(`Found ${this.discoveredSensors.length} binary sensors`);
        } catch (error) {
          this.error('Failed to discover devices:', error);
          this.discoveredSensors = [];
        }
      }

      return connected;
    });

    session.setHandler('list_devices', async () => {
      return this.discoveredSensors.map((device) => ({
        name: device.name || `Sensor ${device.ihcId}`,
        data: {
          id: `ihc-binary-sensor-${device.ihcId}`,
          resourceId: device.ihcId,
        },
        settings: {
          resourceId: device.ihcId,
          sensorType: device.sensorType || 'contact',
          inverting: false,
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

module.exports = BinarySensorDriver;
