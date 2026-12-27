'use strict';

/**
 * Which devices the battery warnings in the controller's log are about.
 * `devices` has the name of each device as the log writes it. Names can differ
 * a little from the log, so a warning no device matches exactly goes to the
 * devices whose name contains it or is contained in it.
 */
export function lowBatteryDevices(devices: Map<string, string>, warnings: string[]): Set<string> {
  const names = [...devices].map(([deviceId, name]) => ({ deviceId, name: name.toLowerCase() }));
  const low = new Set<string>();
  for (const warning of warnings.map((text) => text.toLowerCase())) {
    const exact = names.filter(({ name }) => name === warning);
    const matches = exact.length > 0
      ? exact
      : names.filter(({ name }) => name.includes(warning) || warning.includes(name));
    matches.forEach(({ deviceId }) => low.add(deviceId));
  }
  return low;
}
