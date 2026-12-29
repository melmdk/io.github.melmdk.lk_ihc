# LK IHC for Homey

> **Unofficial community app.** Not made, supported or endorsed by LK or Schneider Electric.
> Names and logos belong to their owners and are used only to show what the app works with.

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)

Native integration for **LK IHC (Intelligent House Control)** systems with Homey Pro.

![LK IHC](assets/images/large.jpg)

## Compatibility

This app works with:

- **LK IHC Controller** (Denmark)
- **ELKO Living System** (Norway/Sweden)

Both systems use the same IHC Controller hardware and SOAP API.

## Features

- **Automatic Device Discovery** - Scans your IHC project file and discovers all supported devices
- **Real-time Updates** - Uses IHC notifications (long-polling) for instant state changes
- **Batch Polling Fallback** - Reliable operation even if notifications fail
- **Full Flow Support** - Triggers, conditions, and actions for all device types
- **Session Management** - Automatic reconnection on session expiry
- **Push Button Support** - Wireless push buttons as flow triggers, and pressed from flows
- **Signal and Battery** - Signal strength of wireless devices, and low battery warnings

## Supported Devices

### Lights

| Product | Model | Capabilities |
|---------|-------|--------------|
| Wireless Dimmer | `_0x4301` - `_0x4308` | On/off, brightness (0-100%) |
| Relay Light | `_0x2202` | On/off |

### Switches

| Product | Model | Capabilities |
|---------|-------|--------------|
| Wireless Relay | `_0x4201` - `_0x4204` | On/off |
| Wired Outlet | `_0x2201` | On/off |

### Binary Sensors

| Product | Model | Sensor Type |
|---------|-------|-------------|
| Door/Window Contact | `_0x2109` | Contact |
| PIR Motion Sensor | `_0x210e` | Motion |
| Smoke Detector | `_0x210a` | Smoke |
| Leak Detector | `_0x210c` | Water |

### Sensors

| Product | Model | Measurement |
|---------|-------|-------------|
| Temperature Sensor | `_0x2124` | Temperature (°C) |
| Humidity Sensor | `_0x2135` | Humidity (%) |
| Light Sensor | `_0x2136` | Luminance (lux) |

### Push Buttons

| Product | Model | Buttons |
|---------|-------|---------|
| 4-Button Wireless | `_0x4102` | 4 buttons |
| 6-Button Wireless | `_0x4103` | 6 buttons |

## Requirements

- **Homey Pro** (local platform, SDK v3)
- **LK IHC Controller** with network access
- Controller IP address and login credentials

## Installation

### From Source

```bash
git clone https://github.com/melmdk/io.github.melmdk.lk_ihc.git
cd io.github.melmdk.lk_ihc
npm install
npx homey app install
```

## Setup

1. **Configure App Settings**
   - Go to Homey App Settings > LK IHC
   - Enter your IHC Controller URL (e.g., `http://192.168.1.100`)
   - Enter your IHC username and password
   - Click "Test Connection" to verify

2. **Add Devices**
   - Go to Devices > + > LK IHC
   - Select the device type you want to add
   - The app will automatically discover devices from your IHC project
   - Select devices from the list, or add manually using resource IDs

## Finding Resource IDs

Resource IDs identify specific inputs/outputs in your IHC system. You can find them in:

- **LK IHC Visual** - Open your project, right-click on a resource, and view its ID
- **IHC Project XML** - Export from IHC Visual and search for resource IDs
- **IHC Controller Web Interface** - Some controller versions expose resource IDs

Resource IDs are typically displayed in hexadecimal (e.g., `0x1234`) but should be entered as decimal numbers in Homey (e.g., `4660`).

## Flow Cards

### Triggers

| Card | Device Type | Description |
|------|-------------|-------------|
| Light turned on | Light | Fires when light turns on |
| Light turned off | Light | Fires when light turns off |
| Switch turned on | Switch | Fires when switch turns on |
| Switch turned off | Switch | Fires when switch turns off |
| Alarm triggered | Binary Sensor | Fires when sensor activates |
| Alarm cleared | Binary Sensor | Fires when sensor deactivates |
| Push button pressed | Push Button | Fires when selected button is pressed |
| Push button long pressed | Push Button | Fires when selected button is held for >1 second |
| Push button double pressed | Push Button | Fires when selected button is pressed twice within 500ms |

> **Note:** Push button flow triggers include a button selector that adapts to the device (4 or 6 buttons).

### Conditions

| Card | Device Type | Description |
|------|-------------|-------------|
| Light is on | Light | Check if light is on |
| Switch is on | Switch | Check if switch is on |
| Sensor is active | Binary Sensor | Check if sensor is triggered |

### Actions

| Card | Device Type | Description |
|------|-------------|-------------|
| Set brightness | Light | Set dimmer level (0-100%) |
| Press button | Push Button | Hold a button on the controller for 0.2-8 seconds (long press dims) |
| Pulse resource | All | Send pulse to IHC resource |
| Set resource value | All | Set IHC resource to specific value |

## Technical Details

### Communication Protocol

The app communicates with the IHC Controller via **SOAP 1.1 over HTTP/HTTPS**:

- **Port 80** (HTTP) for controllers v1-v2
- **Port 443** (HTTPS) for controllers v3+
- **Authentication**: Session-based with cookies
- **Encoding**: UTF-8 XML

### SOAP Services

| Service | Endpoint | Purpose |
|---------|----------|---------|
| AuthenticationService | `/ws/AuthenticationService` | Login/logout |
| ControllerService | `/ws/ControllerService` | Project download |
| ResourceInteractionService | `/ws/ResourceInteractionService` | Read/write values, notifications |
| AirlinkManagementService | `/ws/AirlinkManagementService` | Signal and battery of wireless devices |

### State Updates

1. **Primary**: Long-polling via `waitForResourceValueChanges()` for real-time updates
2. **Safety net**: Batch polling every 5 minutes, and every 30 seconds while notifications do not work
3. **Sync**: Full state sync on device startup and reconnection

## Development

### Commands

```bash
# Install dependencies
npm install

# Build TypeScript
npm run build

# Run linter
npm run lint

# Validate app structure
npx homey app validate

# Run locally (requires Homey Pro on same network)
npx homey app run

# Publish to app store
npx homey app publish
```

### Project Structure

```
├── app.ts                   # Main app entry point
├── api.ts                   # API routes for settings page
├── lib/
│   ├── ihc-api.ts           # SOAP client implementation
│   ├── ihc-project.ts       # IHC project XML parser
│   ├── device-types.ts      # Product ID mappings
│   └── constants.ts         # Shared constants
├── drivers/
│   ├── light/               # Dimmable and relay lights
│   ├── switch/              # Smart switches and outlets
│   ├── binary-sensor/       # Contact, motion, smoke, leak sensors
│   ├── sensor/              # Temperature, humidity, lux sensors
│   └── push-button/         # Wireless push buttons
├── .homeycompose/           # Homey Compose configuration
│   ├── app.json             # App manifest
│   ├── capabilities/        # Custom capabilities
│   ├── discovery/           # mDNS device discovery
│   └── flow/                # Flow card definitions
├── settings/                # App settings page
└── locales/                 # Translations
```

## Troubleshooting

### Connection Failed

- Verify the controller IP address is correct
- Ensure Homey and the controller are on the same network
- Check that the username and password are correct
- Try using `http://` instead of `https://` for older controllers

### Devices Not Discovered

- Make sure devices are configured in your IHC project
- Some device types may require specific product IDs
- Try adding devices manually using resource IDs

### State Updates Delayed

- The app uses real-time notifications, and polls every 30 seconds while they do not work
- Check the Homey app logs for connection errors
- Restart the app if notifications seem stuck

### Resource Not Found

- Ensure the resource ID is in decimal format (not hexadecimal)
- Verify the resource exists in your IHC project
- Check that the resource type matches the device type

## Acknowledgements

This project was inspired by and builds upon the work of several open-source projects:

### Python IHC SDK

The SOAP API implementation is based on the **[ihcsdk](https://github.com/dingusdk/PythonIhcSdk)** Python library by [dingusdk](https://github.com/dingusdk).

> ihcsdk is a Python library for making a SOAP connection to an IHC controller. The primary goal was to make an interface from Home Assistant to IHC.

The ihcsdk library is licensed under the **GNU General Public License v3.0**.

- Repository: https://github.com/dingusdk/PythonIhcSdk
- Website: http://www.dingus.dk/ihc-soap-client-python/

### Home Assistant IHC Integration

The device auto-setup logic and product ID mappings were informed by the **[Home Assistant IHC integration](https://www.home-assistant.io/integrations/ihc/)**, which is part of Home Assistant Core.

- Documentation: https://www.home-assistant.io/integrations/ihc/
- Source: https://github.com/home-assistant/core/tree/dev/homeassistant/components/ihc

## License

This project is licensed under the **GNU General Public License v3.0** - see the [LICENSE](LICENSE) file for details.

```
LK IHC for Homey
Copyright (C) 2026 Martin Lindberg Mogensen

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU General Public License for more details.
```

## Support

- **Issues & Feature Requests**: [GitHub Issues](https://github.com/melmdk/io.github.melmdk.lk_ihc/issues)
- **Email**: martin@melm.dk

## Author

**Martin Lindberg Mogensen**
- Email: martin@melm.dk
- GitHub: [@melmdk](https://github.com/melmdk)

## Pictures

Front picture: [Pexels](https://www.pexels.com/photo/cozy-living-room-with-dim-lighting-and-sofa-32145723/), used under the [Pexels License](https://www.pexels.com/license/).
The device pictures are our own drawings.
