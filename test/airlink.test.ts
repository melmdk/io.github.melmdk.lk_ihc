import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAirlinkSerials } from '../lib/airlink';
import { connectedApi } from './helpers/setup';

const PROJECT = `<utcs_project><groups><group id="_0x1" name="Stue">
  <product_airlink id="_0xe7b54" product_identifier="_0x4103" name="Tryk &gt; 6" serialnumber="_0x640200000001">
    <airlink_input id="_0xe7c5c" name="a > b"><link_from_resource id="_0x2e792d"/></airlink_input>
  </product_airlink>
  <product_dataline id="_0x50" product_identifier="_0x2202"><dataline_output id="_0x51"/></product_dataline>
  <product_airlink id="_0x60" product_identifier="_0x4304" serialnumber="_0x0"><airlink_dimming id="_0x61"/></product_airlink>
  <product_airlink id="_0x89554" product_identifier="_0x4304" serialnumber="_0x640800000002">
    <airlink_dimming id="_0x8985d"/>
  </product_airlink>
</group></groups></utcs_project>`;

test('products and their resources map to the serial number of the wireless product', () => {
  const serials = parseAirlinkSerials(PROJECT);
  assert.equal(serials.get(0xe7b54), 0x640200000001);
  assert.equal(serials.get(0xe7c5c), 0x640200000001);
  assert.equal(serials.get(0x8985d), 0x640800000002);
  assert.equal(serials.has(0x51), false, 'a wired output has none');
  assert.equal(serials.has(0x61), false, 'a product without a serial number has none');
});

test('signal and battery are read for each wireless device', async () => {
  const { fake, api } = await connectedApi();
  fake.airlink = [
    { serial: 109951000000001, signal: 24, battery: 1 },
    { serial: 109951000000002, signal: 15, battery: 0 },
    {
      serial: 5, signal: 0, battery: 0, detected: false,
    },
  ];
  const readings = await api.getAirlinkReadings();
  assert.deepEqual([...readings!], [
    [109951000000001, { signal: 24, lowBattery: false }],
    [109951000000002, { signal: 15, lowBattery: true }],
  ], 'a device the controller has not heard is left out');
});

test('a single wireless device is read too, and none is an empty answer', async () => {
  const { fake, api } = await connectedApi();
  fake.airlink = [{ serial: 7, signal: 30, battery: 1 }];
  assert.equal((await api.getAirlinkReadings())?.size, 1);
  fake.airlink = [];
  assert.equal((await api.getAirlinkReadings())?.size, 0);
});

test('a controller without the wireless service answers null', async () => {
  const { api } = await connectedApi();
  assert.equal(await api.getAirlinkReadings(), null);
});
