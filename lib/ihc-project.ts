'use strict';

import * as zlib from 'zlib';
import { parseStringPromise } from 'xml2js';
import { IhcApi } from './ihc-api';
import {
  PRODUCT_MAPPINGS, parseIhcId, type DeviceClass,
} from './device-types';

/**
 * Discovered device from IHC project
 */
export interface DiscoveredDevice {
  ihcId: number;
  productId: number;
  name: string;
  note: string;
  position: string;
  group: string;
  model: string;
  deviceClass: DeviceClass;
  dimmable?: boolean;
  sensorType?: string;
  measureType?: string;
}

/**
 * IHC Project Parser
 * Downloads and parses the IHC project file to discover devices
 */
export class IhcProjectParser {
  private api: IhcApi;

  constructor(api: IhcApi) {
    this.api = api;
  }

  /**
   * Download and decompress the IHC project XML
   * Uses single request method (less complex than segmented)
   */
  async downloadProject(): Promise<string | null> {
    try {
      // Get base64 encoded, compressed project data
      const base64Data = await this.api.getProject();
      if (!base64Data) {
        return null;
      }

      // Decode base64
      const compressedData = Buffer.from(base64Data, 'base64');

      // Decompress with gzip wrapper (windowBits = 16 + MAX_WBITS = 31)
      const projectXml = zlib.gunzipSync(compressedData).toString('latin1');

      return projectXml;
    } catch (error) {
      console.error('Failed to download project:', error);
      return null;
    }
  }

  /**
   * Download project using segmented approach (for large projects)
   */
  async downloadProjectSegmented(): Promise<string | null> {
    try {
      // Get project info for version numbers
      const projectInfo = await this.api.getProjectInfo();
      if (!projectInfo) {
        return null;
      }

      // Get number of segments
      const numSegments = await this.api.getProjectNumberOfSegments();
      if (numSegments === 0) {
        return null;
      }

      // Download all segments
      const segments: Buffer[] = [];
      for (let i = 0; i < numSegments; i++) {
        const segmentData = await this.api.getProjectSegment(
          i,
          projectInfo.projectMajorRevision,
          projectInfo.projectMinorRevision,
        );
        if (!segmentData) {
          return null;
        }
        // Each segment is base64 encoded but NOT individually compressed
        segments.push(Buffer.from(segmentData, 'base64'));
      }

      // Concatenate all segments
      const compressedData = Buffer.concat(segments);

      // Decompress with gzip wrapper
      const projectXml = zlib.gunzipSync(compressedData).toString('latin1');

      return projectXml;
    } catch (error) {
      console.error('Failed to download project (segmented):', error);
      return null;
    }
  }

  /**
   * Parse project XML and discover devices
   */
  async discoverDevices(projectXml?: string | null): Promise<DiscoveredDevice[]> {
    // Download project if not provided
    let xml = projectXml;
    if (!xml) {
      xml = await this.downloadProject();
      if (!xml) {
        return [];
      }
    }

    const devices: DiscoveredDevice[] = [];

    try {
      // Parse XML
      const project = await parseStringPromise(xml, {
        explicitArray: true,
        mergeAttrs: true,
        explicitRoot: false,
      });

      // Find all groups
      const groups = this.findAllGroups(project);

      for (const group of groups) {
        const groupName = group.name?.[0] || 'Unknown';

        // Search for products matching our mappings
        for (const [productIdentifier, mapping] of Object.entries(PRODUCT_MAPPINGS)) {
          const products = this.findProductsByIdentifier(group, productIdentifier);

          for (const product of products) {
            const productId = this.extractId(product.id);
            const productName = product.name?.[0] || '';
            const productNote = product.note?.[0] || '';
            const productPosition = product.position?.[0] || '';

            // Find resource nodes (inputs/outputs)
            const nodes = this.findResourceNodes(product, mapping.node);

            for (const node of nodes) {
              // Skip settings nodes
              if (node.setting?.[0] === 'yes') {
                continue;
              }

              const ihcId = this.extractId(node.id);
              if (ihcId === 0) continue;

              const nodeName = node.name?.[0] || '';
              // Build descriptive name: "Group - DeviceType" or "Group - NodeName"
              // Use custom node name if different from product name, otherwise use product type
              const typeName = mapping.name;
              let deviceName: string;
              if (nodeName && nodeName !== productName && nodeName !== typeName) {
                // User has set a custom name for this node
                deviceName = `${groupName} - ${nodeName}`;
              } else {
                // Use the device type name from our mappings
                deviceName = `${groupName} - ${typeName}`;
              }

              devices.push({
                ihcId,
                productId,
                name: deviceName,
                note: productNote,
                position: productPosition,
                group: groupName,
                model: productIdentifier,
                deviceClass: mapping.deviceClass,
                dimmable: mapping.dimmable,
                sensorType: mapping.sensorType,
                measureType: mapping.measureType,
              });
            }
          }
        }
      }
    } catch (error) {
      console.error('Failed to parse project XML:', error);
    }

    return devices;
  }

  /**
   * Recursively find all group elements
   */
  private findAllGroups(obj: any, groups: any[] = []): any[] {
    if (!obj || typeof obj !== 'object') {
      return groups;
    }

    if (Array.isArray(obj)) {
      for (const item of obj) {
        this.findAllGroups(item, groups);
      }
    } else {
      if (obj.group) {
        const groupArray = Array.isArray(obj.group) ? obj.group : [obj.group];
        for (const g of groupArray) {
          groups.push(g);
          // Recursively find nested groups
          this.findAllGroups(g, groups);
        }
      }
      // Check other properties
      for (const key of Object.keys(obj)) {
        if (key !== 'group') {
          this.findAllGroups(obj[key], groups);
        }
      }
    }

    return groups;
  }

  /**
   * Find products by product_identifier within a group
   */
  private findProductsByIdentifier(group: any, productIdentifier: string): any[] {
    const products: any[] = [];

    // Check product_dataline
    if (group.product_dataline) {
      const datalineProducts = Array.isArray(group.product_dataline)
        ? group.product_dataline
        : [group.product_dataline];
      for (const p of datalineProducts) {
        if (p.product_identifier?.[0] === productIdentifier) {
          products.push(p);
        }
      }
    }

    // Check product_airlink
    if (group.product_airlink) {
      const airlinkProducts = Array.isArray(group.product_airlink)
        ? group.product_airlink
        : [group.product_airlink];
      for (const p of airlinkProducts) {
        if (p.product_identifier?.[0] === productIdentifier) {
          products.push(p);
        }
      }
    }

    return products;
  }

  /**
   * Find resource nodes within a product
   */
  private findResourceNodes(product: any, nodeType: string): any[] {
    // Handle indexed node types like "dataline_input[1]"
    const match = nodeType.match(/^(.+)\[(\d+)\]$/);
    const baseName = match ? match[1] : nodeType;
    const index = match ? parseInt(match[2], 10) : null;

    const nodes = product[baseName];
    if (!nodes) {
      return [];
    }

    const nodeArray = Array.isArray(nodes) ? nodes : [nodes];

    if (index !== null) {
      // Return specific index only
      return nodeArray[index] ? [nodeArray[index]] : [];
    }

    return nodeArray;
  }

  /**
   * Extract numeric ID from hex string (e.g., "_0x1234" -> 4660)
   */
  private extractId(idAttr: any): number {
    if (!idAttr) return 0;
    const idStr = Array.isArray(idAttr) ? idAttr[0] : idAttr;
    if (typeof idStr !== 'string') return 0;
    return parseIhcId(idStr);
  }
}

/**
 * Group discovered devices by device class
 */
export function groupDevicesByClass(devices: DiscoveredDevice[]): Record<DeviceClass, DiscoveredDevice[]> {
  const grouped: Record<DeviceClass, DiscoveredDevice[]> = {
    light: [],
    switch: [],
    binary_sensor: [],
    sensor: [],
    push_button: [],
  };

  for (const device of devices) {
    grouped[device.deviceClass].push(device);
  }

  return grouped;
}
