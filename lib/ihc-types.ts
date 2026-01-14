'use strict';

/**
 * IHC resource value types
 */
export interface WSBooleanValue {
  type: 'boolean';
  value: boolean;
}

export interface WSIntegerValue {
  type: 'integer';
  value: number;
}

export interface WSFloatValue {
  type: 'float';
  value: number;
}

export interface WSEnumValue {
  type: 'enum';
  definitionTypeID: number;
  enumValueID: number;
  enumName: string;
}

export type IhcValue = WSBooleanValue | WSIntegerValue | WSFloatValue | WSEnumValue;

/**
 * Resource change notification
 */
export interface ResourceChange {
  resourceId: number;
  value: IhcValue;
}

/**
 * IHC API configuration
 */
export interface IhcConfig {
  url: string;
  username: string;
  password: string;
}

/**
 * System info response
 */
export interface SystemInfo {
  serialNumber: string;
  brand: string;
  version: string;
  hwRevision: string;
  swDate: string;
  uptime: string;
}

/**
 * Project info response
 */
export interface ProjectInfo {
  majorRevision: number;
  minorRevision: number;
}

/**
 * Discovered device from project XML
 */
export interface DiscoveredDevice {
  resourceId: number;
  name: string;
  note?: string;
  position?: string;
  productId: string;
  deviceType: 'light' | 'switch' | 'binary-sensor' | 'sensor';
  capabilities: {
    dimmable?: boolean;
    sensorType?: 'temperature' | 'humidity' | 'luminance' | 'contact' | 'motion' | 'smoke' | 'water';
  };
}

/**
 * Device data stored in Homey
 */
export interface IhcDeviceData {
  id: string;
  resourceId: number;
}

/**
 * Device store data
 */
export interface IhcDeviceStore {
  ihcName?: string;
  ihcNote?: string;
  ihcPosition?: string;
}

/**
 * Light device settings
 */
export interface LightSettings {
  dimmable: boolean;
  pollingInterval: number;
}

/**
 * Binary sensor device settings
 */
export interface BinarySensorSettings {
  sensorType: 'contact' | 'motion' | 'smoke' | 'water';
  inverting: boolean;
  pollingInterval: number;
}

/**
 * Sensor device settings
 */
export interface SensorSettings {
  sensorType: 'temperature' | 'humidity' | 'luminance';
  pollingInterval: number;
}
