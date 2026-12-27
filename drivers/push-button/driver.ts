'use strict';

import Homey from 'homey';
import { IhcProjectParser, groupDevicesByClass, type DiscoveredDevice } from '../../lib/ihc-project';

interface PairSession {
  setHandler(event: string, handler: (...args: any[]) => Promise<any>): void;
  emit(event: string, data?: any): void;
  showView(viewId: string): Promise<void>;
  nextView(): Promise<void>;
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
  async onInit() {
    // Register flow card listeners for all push button trigger cards
    const triggerCards = [
      'push_button_pressed',
      'push_button_long_pressed',
      'push_button_double_pressed',
    ];

    for (const cardId of triggerCards) {
      const card = this.homey.flow.getDeviceTriggerCard(cardId);

      // Run listener: only fire if the selected button matches
      card.registerRunListener(async (args, state) => {
        return args.button?.id === state.button;
      });

      this.registerButtonChoice(card);
    }

    const pressCard = this.homey.flow.getActionCard('press_button');
    pressCard.registerRunListener(async (args) => {
      await args.device.pressButton(args.button.id, Math.round(args.seconds * 1000));
      return true;
    });
    this.registerButtonChoice(pressCard);

    this.log('Push button driver initialized');
  }

  /**
   * Autocomplete: buttons 1-N based on the device's button count
   */
  private registerButtonChoice(card: Homey.FlowCard): void {
    card.registerArgumentAutocompleteListener('button', async (query, args) => {
      const buttonCount = args.device?.getSetting('buttonCount') || 4;
      const buttons = [];
      for (let i = 1; i <= buttonCount; i++) {
        buttons.push({
          id: i,
          name: `Button ${i}`,
        });
      }
      return buttons.filter((b) => b.name.toLowerCase().includes(query.toLowerCase()));
    });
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
      let discoveredProducts: PushButtonProduct[] = [];
      try {
        this.log('Discovering push buttons from IHC project...');
        const parser = new IhcProjectParser(app.api);
        const allDevices = await parser.discoverDevices();
        const grouped = groupDevicesByClass(allDevices);
        discoveredProducts = this.groupButtonsByProduct(grouped.push_button);
        this.log(`Found ${discoveredProducts.length} push button products`);
      } catch (error) {
        this.error('Failed to discover devices:', error);
        throw new Error('Failed to discover devices from IHC project');
      }

      // Return discovered products as Homey devices
      return discoveredProducts.map((product) => {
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
