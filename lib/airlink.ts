'use strict';

import type Homey from 'homey';

/** What the controller last heard from a wireless (Airlink) device. */
export interface AirlinkReading {
  /**
   * Signal strength as the controller reports it. The unit is not documented,
   * so it is not shown as dBm; higher is better, and 45 is the highest seen.
   */
  signal: number;
  lowBattery: boolean;
}

export const SIGNAL_CAPABILITY = 'measure_ihc_signal';

function hexAttribute(attributes: string, name: string): number {
  const match = new RegExp(`\\s${name}="_0x([0-9a-f]+)"`, 'i').exec(attributes);
  return match ? parseInt(match[1], 16) : 0;
}

/**
 * Serial numbers of the wireless products in a project, by the ID of the
 * product and of everything inside it (buttons, dimming, relay).
 *
 * Reads the tags only: the app does this while it runs, and a full parse of a
 * project of 1-2 MB is heavy.
 */
export function parseAirlinkSerials(projectXml: string): Map<number, number> {
  const serials = new Map<number, number>();
  const tags = /<(\/?)([a-z_0-9]+)((?:"[^"]*"|[^">])*)>/gi;
  let serial = 0;
  let tag;
  while ((tag = tags.exec(projectXml)) !== null) {
    const [, closing, name, attributes] = tag;
    if (name === 'product_airlink') {
      serial = closing ? 0 : hexAttribute(attributes, 'serialnumber');
    }
    if (serial && !closing) {
      const id = hexAttribute(attributes, 'id');
      if (id) serials.set(id, serial);
    }
    if (name === 'product_airlink' && attributes.endsWith('/')) {
      serial = 0;
    }
  }
  return serials;
}

/** Show the signal on a device. Only wireless devices get a reading, and with it the capability. */
export async function showSignal(device: Homey.Device, signal: number): Promise<void> {
  if (!device.hasCapability(SIGNAL_CAPABILITY)) {
    await device.addCapability(SIGNAL_CAPABILITY);
  }
  await device.setCapabilityValue(SIGNAL_CAPABILITY, signal);
}
