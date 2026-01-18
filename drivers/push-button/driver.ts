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

interface PushButtonProduct {
  productId: number;
  name: string;
  group: string;
  position: string;
  buttonCount: number;
  buttons: DiscoveredDevice[];
}

class PushButtonDriver extends Homey.Driver {
  private controllerUrl = '';
  private username = '';
  private password = '';
  private discoveredProducts: PushButtonProduct[] = [];

  async onInit() {
    this.log('Push button driver initialized');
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

        try {
          this.log('Discovering push buttons from IHC project...');
          const parser = new IhcProjectParser(app.api);
          const allDevices = await parser.discoverDevices();
          const grouped = groupDevicesByClass(allDevices);

          // Group buttons by product (productId)
          this.discoveredProducts = this.groupButtonsByProduct(grouped.push_button);
          this.log(`Found ${this.discoveredProducts.length} push button products`);
        } catch (error) {
          this.error('Failed to discover devices:', error);
          this.discoveredProducts = [];
        }
      }

      return connected;
    });

    session.setHandler('list_devices', async () => {
      return this.discoveredProducts.map((product) => {
        // Build IHC log name format: "Group / Name (Position)" or "Group / Name"
        const baseName = `${product.group} / Tryk ${product.buttonCount} tast`;
        const ihcName = product.position ? `${baseName} (${product.position})` : baseName;

        // Use different icon based on button count
        const iconPath = product.buttonCount === 6 ? '/6-remote.svg' : '/4-remote.svg';

        return {
          name: `${product.group} - Tryk ${product.buttonCount}-tast`,
          data: {
            id: `ihc-pushbutton-${product.productId}`,
            productId: product.productId,
          },
          icon: iconPath,
          settings: {
            productId: `0x${product.productId.toString(16)}`,
            buttonCount: product.buttonCount,
          },
          store: {
            group: product.group,
            position: product.position,
            ihcName, // Store IHC log format name for battery matching
            buttons: product.buttons.map((b) => ({
              ihcId: b.ihcId,
              name: b.name,
            })),
          },
        };
      });
    });

    session.setHandler('showView', async (viewId: string) => {
      if (viewId === 'configure') {
        this.controllerUrl = this.homey.settings.get('controllerUrl') || '';
        this.username = this.homey.settings.get('username') || '';
        this.password = this.homey.settings.get('password') || '';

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
              const parser = new IhcProjectParser(app.api);
              const allDevices = await parser.discoverDevices();
              const grouped = groupDevicesByClass(allDevices);
              this.discoveredProducts = this.groupButtonsByProduct(grouped.push_button);
              this.log(`Auto-discovered ${this.discoveredProducts.length} push button products`);

              await session.showView('list_devices');
            }
          } catch (error) {
            this.log('Auto-connect failed, showing login form:', error);
          }
        }
      }
    });
  }

  /**
   * Group binary sensors into push button products
   * Only include sensors with sensorType 'button'
   */
  private groupButtonsByProduct(sensors: DiscoveredDevice[]): PushButtonProduct[] {
    const productMap = new Map<number, PushButtonProduct>();

    for (const sensor of sensors) {
      if (sensor.sensorType !== 'button') continue;

      const productId = sensor.productId;
      if (!productMap.has(productId)) {
        // Determine button count based on model
        const buttonCount = sensor.model === '_0x4103' ? 6 : 4;

        productMap.set(productId, {
          productId,
          name: sensor.name,
          group: sensor.group,
          position: sensor.position,
          buttonCount,
          buttons: [],
        });
      }

      productMap.get(productId)!.buttons.push(sensor);
    }

    // Sort buttons within each product by ihcId (to get consistent ordering)
    for (const product of productMap.values()) {
      product.buttons.sort((a, b) => a.ihcId - b.ihcId);
    }

    return Array.from(productMap.values());
  }

  async onPairListDevices(): Promise<any[]> {
    return [];
  }
}

module.exports = PushButtonDriver;
