# Plan 001: LK IHC Control - Initial Implementation

**Status:** 🟢 ALL PHASES COMPLETE - Ready for Publishing
**Created:** 2026-01-14
**Updated:** 2026-01-17
**Author:** Martin Lindberg Mogensen

---

## Recent Enhancements (2026-01-17)

### Auto-Login with Saved Credentials
- Pairing flow now automatically uses saved credentials
- Skips login screen if credentials are already configured
- Falls back to manual login if auto-connect fails

### Improved Device Naming
- Device names now include group (room) and device type
- Format: `{Group} - {DeviceType}` (e.g., "Stue - Wireless Lamp Outlet Dimmer")
- Custom node names from IHC project are preserved if set

### Wireless Push Button Support
Added support for wireless push buttons as binary sensors:
- `_0x4102` - Wireless Push Button 4-btn
- `_0x4103` - Wireless Push Button 6-btn
- Each button is discovered as a separate binary sensor
- Can be used as triggers in Homey flows

### Real-Time Updates (Long-Polling)
- Event-driven updates via `waitForResourceValueChanges()`
- Changes detected within 10-100ms
- Automatic fallback to periodic polling if long-polling fails
- Initial sync on device startup ensures correct state

---

## Hardware Test Results (2026-01-15)

Tested against real IHC controller at `http://192.168.1.100`:

| Test | Result |
|------|--------|
| Authentication | ✅ Success |
| Read dimmer values | ✅ Success |
| Read binary sensors | ✅ Success |
| Write dimmer value | ✅ Success |
| Batch read | ✅ Success (5 values returned) |
| System info | ✅ Success (LK v3.3.44, Serial CN1735004410) |
| Project download | ✅ Success (1.67 MB, 16 segments) |
| Auto-discovery | ✅ Success (26 lights found) |

**All functionality verified working.**

---

## Overview

Implement a Homey app for LK IHC (Intelligent House Control) systems that communicates with the IHC Controller via SOAP/HTTP to control lights, switches, and sensors.

---

## Phase 1: Core Infrastructure

### 1.1 Project Setup
- [x] Update `.homeycompose/app.json` with complete metadata
- [x] Configure `package.json` with required dependencies
- [x] Set up TypeScript configuration (tsconfig.json)
- [x] Create base `app.ts` with IHC API client initialization
- [x] Set up git remote and initial commit

**Dependencies to add:**
```json
{
  "xml2js": "^0.6.2",
  "node-fetch": "^2.7.0"
}
```

### 1.2 IHC API Client (`lib/ihc-api.ts`)
- [x] Implement SOAP envelope builder
- [x] Implement HTTP client with cookie/session handling
- [x] Implement authentication (`authenticate`)
- [x] Implement resource value reading (`getResourceValue`, `getResourceValues`)
- [x] Implement resource value writing (`setResourceValue`)
- [x] Implement value type wrappers (Boolean, Integer, Float)
- [x] Implement retry logic for 502/503/504 errors
- [x] Implement re-authentication on session expiry

**Key Methods:**
```typescript
class IhcApi {
  async authenticate(url: string, username: string, password: string): Promise<boolean>
  async getResourceValue(resourceId: number): Promise<any>
  async setResourceValue(resourceId: number, value: IhcValue): Promise<boolean>
  async enableNotifications(resourceIds: number[]): Promise<boolean>
  async waitForChanges(timeout: number): Promise<ResourceChange[]>
}
```

### 1.3 Project Parser (`lib/ihc-project.ts`)
- [x] Implement segmented project download
- [x] Implement zlib decompression and base64 decoding
- [x] Implement XML parsing for device discovery
- [x] Extract resource IDs, names, positions from project
- [x] Map product identifiers to device types

**Note:** Project download is optional for manual configuration but required for auto-setup. Some older controller firmware may not support project download endpoints.

### 1.4 Device Type Mappings (`lib/device-types.ts`)
- [x] Define product identifier constants
- [x] Create mapping from product ID to Homey device class
- [x] Define node types for resource extraction

---

## Phase 2: Pairing Flow

### 2.1 Controller Discovery & Configuration
- [x] Create pairing flow in driver.compose.json
- [x] Implement credential login view (`login_credentials`)
- [x] Implement controller connection test
- [x] Store controller URL and credentials in app settings

**Pairing Steps:**
1. User enters controller IP/URL
2. User enters username/password
3. App tests connection and authenticates
4. If auto-setup enabled: download project and discover devices
5. User selects devices to add
6. Devices are created with resource IDs stored

### 2.2 Manual Device Addition
- [x] Create device list view for discovered devices
- [x] Support manual resource ID entry
- [x] Validate resource ID exists on controller

---

## Phase 3: Device Drivers

### 3.1 Light Driver (`drivers/light/`)

**Capabilities:**
- `onoff` - Turn light on/off
- `dim` - Set brightness (0-1 → 0-100 IHC)

**Files:**
- [x] `driver.compose.json` - Driver manifest
- [x] `driver.ts` - Pairing logic, device discovery
- [x] `device.ts` - Device control logic

**Implementation:**
```typescript
class LightDevice extends Homey.Device {
  async onInit() {
    this.registerCapabilityListener('onoff', this.onCapabilityOnOff.bind(this));
    this.registerCapabilityListener('dim', this.onCapabilityDim.bind(this));
    this.startPolling();
  }

  async onCapabilityOnOff(value: boolean) {
    const resourceId = this.getData().resourceId;
    if (this.getSetting('dimmable')) {
      await this.api.setResourceValue(resourceId, { type: 'integer', value: value ? 100 : 0 });
    } else {
      await this.api.setResourceValue(resourceId, { type: 'boolean', value });
    }
  }

  async onCapabilityDim(value: number) {
    const brightness = Math.round(value * 100);
    await this.api.setResourceValue(this.getData().resourceId, { type: 'integer', value: brightness });
  }
}
```

**Device Settings:**
- `dimmable` (boolean) - Whether light supports dimming
- `resourceId` (number) - IHC resource ID

### 3.2 Switch Driver (`drivers/switch/`)

**Capabilities:**
- `onoff` - Turn switch on/off

**Files:**
- [x] `driver.compose.json`
- [x] `driver.ts`
- [x] `device.ts`

**Implementation:**
- [x] Boolean value control
- [x] Optional pulse mode (momentary switches)

### 3.3 Binary Sensor Driver (`drivers/binary-sensor/`)

**Capabilities:**
- `alarm_contact` - Door/window open/closed
- `alarm_motion` - Motion detected
- `alarm_smoke` - Smoke detected
- `alarm_water` - Leak detected

**Files:**
- [x] `driver.compose.json`
- [x] `driver.ts`
- [x] `device.ts`

**Device Settings:**
- `sensorType` (enum) - contact, motion, smoke, water
- `inverting` (boolean) - Invert boolean value
- `resourceId` (number) - IHC resource ID

### 3.4 Sensor Driver (`drivers/sensor/`)

**Capabilities:**
- `measure_temperature` - Temperature in °C
- `measure_humidity` - Humidity in %
- `measure_luminance` - Light level in lux

**Files:**
- [x] `driver.compose.json`
- [x] `driver.ts`
- [x] `device.ts`

**Device Settings:**
- `sensorType` (enum) - temperature, humidity, luminance
- `resourceId` (number) - IHC resource ID

---

## Phase 4: State Synchronization

### 4.1 Polling Implementation
- [x] Implement 30-second polling interval (configurable)
- [x] Batch resource value reads for efficiency (centralized in app.ts)
- [x] Update Homey capabilities on value changes
- [x] Handle connection errors gracefully

### 4.2 Event-Driven Updates (Optional Enhancement)
- [x] Implement `enableRuntimeValueNotifications()` (API method ready)
- [x] Implement long-polling with `waitForResourceValueChanges()` (API method ready)
- [x] Background notification handler in app.ts
- [x] Dispatch updates to relevant devices

---

## Phase 5: Flow Cards ✅ COMPLETE

### 5.1 Trigger Cards
- [x] Light turned on/off
- [x] Switch turned on/off
- [x] Binary sensor triggered/cleared (covers motion, door/window, smoke, leak)

### 5.2 Condition Cards
- [x] Light is on/off
- [x] Switch is on/off
- [x] Binary sensor is active/inactive
- [x] Sensor value above threshold

### 5.3 Action Cards
- [x] Set light brightness
- [x] Pulse IHC resource (momentary)
- [x] Set IHC resource value (advanced)

---

## Phase 6: App Settings & UI

### 6.1 App Settings Page
- [x] Controller connection settings
- [x] Polling interval configuration
- [x] Connection status display
- [x] Manual reconnect button (test connection)

### 6.2 Device Settings
- [x] Resource ID display (editable)
- [x] IHC name/note/position from project (stored in device store)
- [x] Inverting option for binary sensors

---

## Phase 7: Testing & Polish

### 7.1 Validation
- [x] Run `npx homey app validate` (passed at debug level)
- [x] Run `npx homey app validate --level publish` (passed)
- [x] Test all device types with real hardware (core read/write working)
- [x] Test error handling and reconnection

### 7.2 Documentation
- [x] Update README.txt with usage instructions
- [x] Add app store description
- [x] Create app store images (small, large, xlarge)

### 7.3 CI/CD
- [x] Set up GitHub Actions for validation
- [x] Set up GitHub Actions for publishing on tag

---

## Task List Summary

### Immediate Tasks (Phase 1) ✅ COMPLETE
1. [x] Set up git remote
2. [x] Update package.json with dependencies
3. [x] Create `lib/ihc-api.ts` with SOAP client
4. [x] Implement authentication
5. [x] Implement resource read/write

### Short-term Tasks (Phase 2-3) ✅ COMPLETE
6. [x] Create pairing flow
7. [x] Implement light driver
8. [x] Implement switch driver
9. [x] Implement binary-sensor driver
10. [x] Implement sensor driver

### Medium-term Tasks (Phase 4-5) ✅ COMPLETE
11. [x] Implement polling (batch polling with centralized coordination)
12. [x] Create flow cards (6 triggers, 4 conditions, 3 actions)
13. [x] Add app settings page

### Final Tasks (Phase 6-7) ✅ COMPLETE
14. [x] Testing with hardware
15. [x] App store preparation (proper images, descriptions)
16. [x] CI/CD setup

---

## Technical Notes

### SOAP Request Format
```xml
<?xml version="1.0" encoding="UTF-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
  <s:Body>
    <authenticate1 xmlns="utcs">
      <password>password</password>
      <username>username</username>
      <application>treeview</application>
    </authenticate1>
  </s:Body>
</s:Envelope>
```

### Resource Value Types
```typescript
interface WSBooleanValue { type: 'boolean'; value: boolean; }
interface WSIntegerValue { type: 'integer'; value: number; }
interface WSFloatValue { type: 'float'; value: number; }
type IhcValue = WSBooleanValue | WSIntegerValue | WSFloatValue;
```

### Dimmer Value Mapping
- Homey: 0.0 - 1.0 (float)
- IHC: 0 - 100 (integer)
- Conversion: `ihcValue = Math.round(homeyValue * 100)`

### Resource ID Format
- Project XML: Hexadecimal (e.g., `_0x2109`)
- API calls: Decimal integer (e.g., `8457`)
- Conversion: `parseInt(hexString.replace('_0x', ''), 16)`

---

## Reference Configuration

Based on actual user setup, the app should support:
- **20+ dimmable lights** (integer resource values 0-100)
- **10+ binary sensors** (button presses, scene triggers)
- **Manual configuration** (auto_setup: false preference)

Example resource IDs from user config:
- Dimmable lights: 1001, 1002, 3183453, etc.
- Binary sensors: 2001, 2002, 950620, etc.

---

## Risks & Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| SOAP complexity | High | Use reference Python SDK as guide |
| Controller v3 SSL | Medium | Implement certificate handling |
| Session timeout | Medium | Implement auto-reconnection |
| Large project files | Low | Use segmented download |
| Concurrent connections | Low | Serialize requests |

---

## Success Criteria

1. ✅ User can pair controller with credentials
2. ✅ User can add lights with manual resource IDs
3. ✅ Lights can be turned on/off and dimmed
4. ✅ State syncs from controller to Homey
5. ✅ Binary sensors trigger correctly
6. ✅ App passes Homey validation
7. ✅ App can be published to Homey App Store
