import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lowBatteryDevices } from '../lib/battery-status';

const NAMES = new Map([['plain', 'Stue / Tryk 6 tast'], ['pejs', 'Stue / Tryk 6 tast (Pejs)'], ['bad', 'Bad / Tryk 4 tast']]);

test('a warning that names one device exactly is not given to a device with a similar name', () => {
  assert.deepEqual([...lowBatteryDevices(NAMES, ['stue / tryk 6 tast (pejs)'])], ['pejs']);
});

test('a warning no device matches exactly falls back to a partial match', () => {
  assert.deepEqual([...lowBatteryDevices(NAMES, ['Bad / Tryk 4 tast (Vindue)'])], ['bad']);
});
