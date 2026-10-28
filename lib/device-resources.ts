'use strict';

/** What device-resources needs from a registered device. */
export interface ResourceUser {
  resourceId: number;
}

/**
 * Each resource ID used by the registered devices, once
 */
export function resourceIdsOf(devices: Map<string, ResourceUser>): number[] {
  return [...new Set([...devices.values()].map((device) => device.resourceId))];
}

/**
 * Remove a device from the registered devices.
 * Returns the resource IDs still in use when the device's resource is no
 * longer used by any device (the app passes them to
 * IhcApi.setNotificationResources, so the resource is not re-subscribed after
 * the next re-authentication), or null when nothing changed.
 */
export function removeDevice(devices: Map<string, ResourceUser>, deviceId: string): number[] | null {
  const device = devices.get(deviceId);
  if (!device) {
    return null;
  }
  devices.delete(deviceId);
  const remaining = resourceIdsOf(devices);
  return remaining.includes(device.resourceId) ? null : remaining;
}
