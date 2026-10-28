/**
 * IHC Controller API Test Script
 * Tests connectivity and basic operations against a real IHC controller.
 * Reads the controller URL and credentials from IHC_URL, IHC_USERNAME and IHC_PASSWORD.
 * Not part of the app archive (see .homeyignore and tsconfig.json).
 */

import { IhcApi } from '../lib/ihc-api';
import { IhcProjectParser, groupDevicesByClass } from '../lib/ihc-project';

const { IHC_URL, IHC_USERNAME, IHC_PASSWORD } = process.env;
if (!IHC_URL || !IHC_USERNAME || !IHC_PASSWORD) {
  console.error('Usage: IHC_URL=http://<controller> IHC_USERNAME=<user> IHC_PASSWORD=<password> node .test-build/scripts/test-ihc.js');
  console.error('(build it first with: npx tsc -p tsconfig.test.json)');
  process.exit(1);
}

const CONFIG = {
  url: IHC_URL,
  username: IHC_USERNAME,
  password: IHC_PASSWORD,
};

// Sample resource IDs: replace them with your own
const TEST_RESOURCES = {
  lights: [
    { id: 1001, name: 'light_1', dimmable: true },
    { id: 1002, name: 'light_2', dimmable: true },
    { id: 1003, name: 'light_3', dimmable: true },
  ],
  binarySensors: [
    { id: 2001, name: 'input_1' },
    { id: 2002, name: 'input_2' },
  ],
};

async function runTests() {
  const api = new IhcApi();

  console.log('='.repeat(60));
  console.log('IHC Controller API Test');
  console.log('='.repeat(60));
  console.log(`Target: ${CONFIG.url}`);
  console.log('');

  // Test 1: Authentication
  console.log('TEST 1: Authentication');
  console.log('-'.repeat(40));
  api.configure(CONFIG);

  try {
    const authResult = await api.authenticate();
    if (authResult) {
      console.log('✓ Authentication successful');
    } else {
      console.log('✗ Authentication failed - check credentials');
      return;
    }
  } catch (error) {
    console.log(`✗ Authentication error: ${(error as Error).message}`);
    return;
  }
  console.log('');

  // Test 2: System Info
  console.log('TEST 2: System Information');
  console.log('-'.repeat(40));
  try {
    const sysInfo = await api.getSystemInfo();
    if (sysInfo) {
      console.log(`✓ Brand: ${sysInfo.brand || 'N/A'}`);
      console.log(`  Version: ${sysInfo.version || 'N/A'}`);
      console.log(`  Serial: ${sysInfo.serialNumber || 'N/A'}`);
      console.log(`  HW Rev: ${sysInfo.hwRevision || 'N/A'}`);
      console.log(`  Uptime: ${sysInfo.uptime || 'N/A'}`);
    } else {
      console.log('✗ Failed to get system info');
    }
  } catch (error) {
    console.log(`✗ System info error: ${(error as Error).message}`);
  }
  console.log('');

  // Test 3: Read Light Values
  console.log('TEST 3: Read Light Resource Values');
  console.log('-'.repeat(40));
  for (const light of TEST_RESOURCES.lights) {
    try {
      const value = await api.getResourceValue(light.id);
      if (value) {
        const displayValue = value.type === 'integer' ? `${value.value}%`
          : value.type === 'boolean' ? (value.value ? 'ON' : 'OFF')
            : JSON.stringify(value);
        console.log(`✓ ${light.name} (${light.id}): ${displayValue}`);
      } else {
        console.log(`✗ ${light.name} (${light.id}): No value returned`);
      }
    } catch (error) {
      console.log(`✗ ${light.name} (${light.id}): ${(error as Error).message}`);
    }
  }
  console.log('');

  // Test 4: Read Binary Sensor Values
  console.log('TEST 4: Read Binary Sensor Values');
  console.log('-'.repeat(40));
  for (const sensor of TEST_RESOURCES.binarySensors) {
    try {
      const value = await api.getResourceValue(sensor.id);
      if (value) {
        const displayValue = value.type === 'boolean' ? (value.value ? 'ACTIVE' : 'INACTIVE')
          : JSON.stringify(value);
        console.log(`✓ ${sensor.name} (${sensor.id}): ${displayValue}`);
      } else {
        console.log(`✗ ${sensor.name} (${sensor.id}): No value returned`);
      }
    } catch (error) {
      console.log(`✗ ${sensor.name} (${sensor.id}): ${(error as Error).message}`);
    }
  }
  console.log('');

  // Test 5: Batch Read
  console.log('TEST 5: Batch Read Multiple Resources');
  console.log('-'.repeat(40));
  const allIds = [
    ...TEST_RESOURCES.lights.map((l) => l.id),
    ...TEST_RESOURCES.binarySensors.map((s) => s.id),
  ];
  try {
    const values = await api.getResourceValues(allIds);
    console.log(`✓ Batch read returned ${values.size} values`);
    for (const [id, value] of values) {
      const name = [...TEST_RESOURCES.lights, ...TEST_RESOURCES.binarySensors]
        .find((r) => r.id === id)?.name || 'unknown';
      console.log(`  ${name} (${id}): ${JSON.stringify(value)}`);
    }
  } catch (error) {
    console.log(`✗ Batch read error: ${(error as Error).message}`);
  }
  console.log('');

  // Test 6: Write Test (set a light to 50% then back)
  console.log('TEST 6: Write Test (light_1 brightness)');
  console.log('-'.repeat(40));
  const testLight = TEST_RESOURCES.lights[0];
  try {
    // Read current value
    const currentValue = await api.getResourceValue(testLight.id);
    const currentBrightness = currentValue?.type === 'integer' ? currentValue.value : 0;
    console.log(`  Current brightness: ${currentBrightness}%`);

    // Set to 50%
    console.log('  Setting to 50%...');
    const setResult = await api.setResourceValue(testLight.id, { type: 'integer', value: 50 });
    console.log(`  Set result: ${setResult ? '✓ Success' : '✗ Failed'}`);

    // Read new value
    await new Promise((r) => setTimeout(r, 500)); // Wait a bit
    const newValue = await api.getResourceValue(testLight.id);
    const newBrightness = newValue?.type === 'integer' ? newValue.value : 0;
    console.log(`  New brightness: ${newBrightness}%`);

    // Restore original value
    console.log(`  Restoring to ${currentBrightness}%...`);
    await api.setResourceValue(testLight.id, { type: 'integer', value: currentBrightness });
    console.log('  ✓ Restored');
  } catch (error) {
    console.log(`✗ Write test error: ${(error as Error).message}`);
  }
  console.log('');

  // Test 7: Project Info
  console.log('TEST 7: Project Info');
  console.log('-'.repeat(40));
  try {
    const projectInfo = await api.getProjectInfo();
    if (projectInfo) {
      console.log(`✓ Project Major Revision: ${projectInfo.projectMajorRevision}`);
      console.log(`  Project Minor Revision: ${projectInfo.projectMinorRevision}`);
    } else {
      console.log('✗ Failed to get project info');
    }

    const numSegments = await api.getProjectNumberOfSegments();
    console.log(`  Number of segments: ${numSegments}`);

    const state = await api.getState();
    console.log(`  Controller state: ${state || 'N/A'}`);
  } catch (error) {
    console.log(`✗ Project info error: ${(error as Error).message}`);
  }
  console.log('');

  // Test 8: Project Download & Device Discovery
  console.log('TEST 8: Project Download & Device Discovery');
  console.log('-'.repeat(40));
  try {
    const parser = new IhcProjectParser(api);
    console.log('  Downloading project...');
    const projectXml = await parser.downloadProject();

    if (projectXml) {
      console.log(`✓ Project downloaded (${projectXml.length} bytes)`);
      console.log('  Parsing for devices...');

      const devices = await parser.discoverDevices(projectXml);
      console.log(`✓ Found ${devices.length} devices`);

      const grouped = groupDevicesByClass(devices);
      console.log(`  - Lights: ${grouped.light.length}`);
      console.log(`  - Switches: ${grouped.switch.length}`);
      console.log(`  - Binary sensors: ${grouped.binary_sensor.length}`);
      console.log(`  - Sensors: ${grouped.sensor.length}`);

      // Show first few devices of each type
      for (const [deviceClass, devs] of Object.entries(grouped)) {
        if (devs.length > 0) {
          console.log(`\n  ${deviceClass} devices (first 3):`);
          for (const dev of devs.slice(0, 3)) {
            console.log(`    - ${dev.name} (ID: ${dev.ihcId}, Group: ${dev.group})`);
          }
        }
      }
    } else {
      console.log('✗ Failed to download project');
    }
  } catch (error) {
    console.log(`✗ Project discovery error: ${(error as Error).message}`);
  }
  console.log('');

  console.log('='.repeat(60));
  console.log('Tests Complete');
  console.log('='.repeat(60));
}

runTests().catch(console.error);
