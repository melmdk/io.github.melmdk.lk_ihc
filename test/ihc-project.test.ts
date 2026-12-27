import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IhcProjectParser } from '../lib/ihc-project';
import { IhcApi } from '../lib/ihc-api';

test('a PIR sensor uses its first input: dataline_input[1] counts from 1, as in Home Assistant', async () => {
  const xml = `<utcs_project><groups><group name="Gang"><product_dataline id="_0x10" product_identifier="_0x210e" name="PIR">
    <dataline_input id="_0x11" name="Bevægelse"/><dataline_input id="_0x12" name="Skumring"/>
  </product_dataline></group></groups></utcs_project>`;
  const devices = await new IhcProjectParser(new IhcApi()).discoverDevices(xml);
  assert.deepEqual(devices.map((device) => device.ihcId), [0x11]);
});

test('a magnet contact is on while closed, so its value is inverted', async () => {
  const xml = `<utcs_project><groups><group name="Gang"><product_dataline id="_0x10" product_identifier="_0x2109" name="Magnet">
    <dataline_input id="_0x11" name="Kontakt"/></product_dataline><product_dataline id="_0x20" product_identifier="_0x210a" name="Røg">
    <dataline_input id="_0x21" name="Røg"/></product_dataline></group></groups></utcs_project>`;
  const devices = await new IhcProjectParser(new IhcApi()).discoverDevices(xml);
  assert.deepEqual(devices.map((device) => [device.ihcId, device.inverting]), [[0x11, true], [0x21, false]]);
});
