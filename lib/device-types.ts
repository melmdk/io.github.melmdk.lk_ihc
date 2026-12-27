'use strict';

/**
 * IHC Product Identifier to Device Type Mappings
 * Based on Home Assistant IHC integration auto_setup.yaml
 */

export type DeviceClass = 'light' | 'switch' | 'binary_sensor' | 'sensor' | 'push_button';
export type SensorType = 'contact' | 'motion' | 'smoke' | 'water' | 'generic' | 'button';
export type MeasureType = 'temperature' | 'humidity' | 'luminance';

export interface ProductMapping {
  deviceClass: DeviceClass;
  xpath: string;
  node: string;
  dimmable?: boolean;
  sensorType?: SensorType;
  measureType?: MeasureType;
  /** The input is on while the sensor is at rest */
  inverting?: boolean;
  name: string;
}

/**
 * Product identifier mappings from IHC project XML
 * Product identifiers are hex values like _0x2109
 */
export const PRODUCT_MAPPINGS: Record<string, ProductMapping> = {
  // Binary Sensors - Dataline devices
  _0x2109: {
    deviceClass: 'binary_sensor',
    xpath: './/product_dataline[@product_identifier="_0x2109"]',
    node: 'dataline_input',
    sensorType: 'contact',
    inverting: true,
    name: 'Magnet Contact',
  },
  _0x210e: {
    deviceClass: 'binary_sensor',
    xpath: './/product_dataline[@product_identifier="_0x210e"]',
    node: 'dataline_input[1]',
    sensorType: 'motion',
    name: 'PIR Sensor',
  },
  _0x210f: {
    deviceClass: 'binary_sensor',
    xpath: './/product_dataline[@product_identifier="_0x210f"]',
    node: 'dataline_input',
    sensorType: 'motion',
    name: 'PIR Alarm Sensor',
  },
  _0x210a: {
    deviceClass: 'binary_sensor',
    xpath: './/product_dataline[@product_identifier="_0x210a"]',
    node: 'dataline_input',
    sensorType: 'smoke',
    name: 'Smoke Detector',
  },
  _0x210c: {
    deviceClass: 'binary_sensor',
    xpath: './/product_dataline[@product_identifier="_0x210c"]',
    node: 'dataline_input',
    sensorType: 'water',
    name: 'Leak Detector',
  },
  _0x2110: {
    deviceClass: 'binary_sensor',
    xpath: './/product_dataline[@product_identifier="_0x2110"]',
    node: 'dataline_input',
    sensorType: 'generic',
    name: 'Light Detector',
  },

  // Push Buttons - Wireless (Airlink)
  _0x4102: {
    deviceClass: 'push_button',
    xpath: './/product_airlink[@product_identifier="_0x4102"]',
    node: 'airlink_input',
    sensorType: 'button',
    name: 'Wireless Push Button 4-btn',
  },
  _0x4103: {
    deviceClass: 'push_button',
    xpath: './/product_airlink[@product_identifier="_0x4103"]',
    node: 'airlink_input',
    sensorType: 'button',
    name: 'Wireless Push Button 6-btn',
  },

  // Lights - Airlink dimmers
  _0x4301: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4301"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: 'Wireless Dimmer (Mobil VU)',
  },
  _0x4302: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4302"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: 'Wireless Dimmer (Lamputtag)',
  },
  _0x4303: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4303"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: 'Mobile Wireless Dimmer',
  },
  _0x4304: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4304"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: 'Wireless Lamp Outlet Dimmer',
  },
  _0x4305: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4305"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: 'Wireless Blind Dimmer',
  },
  _0x4306: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4306"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: 'Wireless Universal Dimmer',
  },
  _0x4307: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4307"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: 'Wireless Dimmer (3-wire Puck 1-btn)',
  },
  _0x4308: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4308"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: 'Wireless Dimmer (3-wire Puck 2-btn)',
  },
  _0x4401: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4401"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: 'Wireless Combi Dimmer (2-btn touch)',
  },
  _0x4402: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4402"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: 'Wireless Combi Dimmer (4-btn touch)',
  },
  _0x4406: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4406"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: 'Wireless Combi Dimmer (4-btn)',
  },
  _0x4410: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4410"]',
    node: 'airlink_dimming',
    dimmable: true,
    name: '2-Channel RS485 Dimmer',
  },

  // Lights - Relays (non-dimmable)
  _0x4202: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4202"]',
    node: 'airlink_relay',
    dimmable: false,
    name: 'Wireless Lamp Outlet Relay',
  },
  _0x4403: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4403"]',
    node: 'airlink_relay',
    dimmable: false,
    name: 'Wireless Combi Relay (2-btn)',
  },
  _0x4404: {
    deviceClass: 'light',
    xpath: './/product_airlink[@product_identifier="_0x4404"]',
    node: 'airlink_relay',
    dimmable: false,
    name: 'Wireless Combi Relay (4-btn)',
  },
  _0x2202: {
    deviceClass: 'light',
    xpath: './/product_dataline[@product_identifier="_0x2202"]',
    node: 'dataline_output',
    dimmable: false,
    name: 'Dataline Lamp Outlet',
  },

  // Switches - Airlink/Dataline relays
  _0x4201: {
    deviceClass: 'switch',
    xpath: './/product_airlink[@product_identifier="_0x4201"]',
    node: 'airlink_relay',
    name: 'Wireless Plug Outlet',
  },
  _0x4203: {
    deviceClass: 'switch',
    xpath: './/product_airlink[@product_identifier="_0x4203"]',
    node: 'airlink_relay',
    name: 'Dataline Universal Relay',
  },
  _0x4204: {
    deviceClass: 'switch',
    xpath: './/product_airlink[@product_identifier="_0x4204"]',
    node: 'airlink_relay',
    name: 'Wireless Mobile Relay',
  },
  _0x2201: {
    deviceClass: 'switch',
    xpath: './/product_dataline[@product_identifier="_0x2201"]',
    node: 'dataline_output',
    name: 'Dataline Plug Outlet',
  },

  // Sensors - Temperature/Humidity/Light
  _0x2124: {
    deviceClass: 'sensor',
    xpath: './/product_dataline[@product_identifier="_0x2124"]',
    node: 'resource_temperature',
    measureType: 'temperature',
    name: 'Temperature Sensor',
  },
  _0x2135: {
    deviceClass: 'sensor',
    xpath: './/product_dataline[@product_identifier="_0x2135"]',
    node: 'resource_humidity_level',
    measureType: 'humidity',
    name: 'Humidity Sensor',
  },
  _0x2136: {
    deviceClass: 'sensor',
    xpath: './/product_dataline[@product_identifier="_0x2136"]',
    node: 'resource_light',
    measureType: 'luminance',
    name: 'Light Level Sensor',
  },
};

/**
 * Get product mapping by identifier
 */
export function getProductMapping(productIdentifier: string): ProductMapping | null {
  return PRODUCT_MAPPINGS[productIdentifier] || null;
}

/**
 * Get all mappings for a device class
 */
export function getMappingsForClass(deviceClass: DeviceClass): ProductMapping[] {
  return Object.values(PRODUCT_MAPPINGS).filter((m) => m.deviceClass === deviceClass);
}

/**
 * Parse hex ID from IHC project XML (e.g., "_0x1234" -> 4660)
 */
export function parseIhcId(hexId: string): number {
  return parseInt(hexId.replace(/^_/, ''), 16);
}
