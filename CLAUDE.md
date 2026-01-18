# LK IHC Control - Homey App Development Guide

## Project Overview

Homey app for integrating LK IHC (Intelligent House Control) systems via the IHC Controller.

**App ID:** `io.github.melmdk.lk_ihc`

**Also sold as:**
- ELKO Living System (Norway/Sweden)

---

## Development Guidelines

### Conventional Commits

All commits must follow the [Conventional Commits](https://www.conventionalcommits.org/) specification:

```
<type>(<scope>): <description>

[optional body]

[optional footer(s)]
```

**Types:**
- `feat` - New feature
- `fix` - Bug fix
- `docs` - Documentation only
- `style` - Formatting, no code change
- `refactor` - Code change that neither fixes a bug nor adds a feature
- `test` - Adding or updating tests
- `chore` - Maintenance tasks, dependencies, CI

**Scopes:** `api`, `light`, `sensor`, `switch`, `binary-sensor`, `pairing`, `flow`, `ci`

**Examples:**
```
feat(light): add dimmer support
fix(api): handle SOAP timeout gracefully
docs: update pairing instructions
chore(ci): add validation workflow
```

### Plans

Plans are stored in `plans/` and archived in `plans/archive/` when completed.

**Plan file format:**
- Name: `NNN-short-description.md` (e.g., `001-initial-implementation.md`)
- Include status, progress checkboxes, and technical details
- Update checkboxes as tasks are completed
- Move to `plans/archive/` when fully complete

### Code Style

- Use ES6+ syntax (async/await, arrow functions, destructuring)
- Use JSDoc comments for public APIs
- Keep files focused and under 300 lines when possible
- Use meaningful variable names (no single letters except loop indices)

### Error Handling

- Always catch and log errors with context
- Use `this.error()` in Homey classes
- Set devices unavailable on connection failures: `this.setUnavailable(message)`
- Recover gracefully when connection is restored

---

## Quick Commands

```bash
# Install dependencies
npm install

# Validate app structure
npx homey app validate

# Run locally (requires Homey Pro)
npx homey app run

# Publish to app store
npx homey app publish
```

---

## Architecture

### API Communication

The IHC Controller uses **SOAP over HTTP/HTTPS**:

- **Protocol:** SOAP 1.1 with XML envelope
- **HTTP Port:** 80 (HTTP) or 443 (HTTPS for v3+ controllers)
- **Authentication:** Session-based with cookies
- **Format:** UTF-8 encoded XML

**SOAP Endpoints:**
| Service | Path | Purpose |
|---------|------|---------|
| AuthenticationService | `/ws/AuthenticationService` | Login/logout |
| ControllerService | `/ws/ControllerService` | Project download, state |
| ResourceInteractionService | `/ws/ResourceInteractionService` | Read/write values, notifications |
| ConfigurationService | `/ws/ConfigurationService` | System info, logs |

**Key Operations:**
- `authenticate(username, password, application)` - Login
- `getIHCProject()` / `getIHCProjectSegment()` - Download project XML
- `getResourceValue(resourceID)` - Read single value
- `setResourceValue(resourceID, value)` - Write value
- `enableRuntimeValueNotifications(resourceIDs)` - Subscribe to changes
- `waitForResourceValueChanges(timeout)` - Long-poll for updates

### Resource Value Types

| Type | Use Case |
|------|----------|
| `WSBooleanValue` | Switches, binary sensors |
| `WSIntegerValue` | Dimmers (0-100) |
| `WSFloatingPointValue` | Temperature, humidity |
| `WSEnumValue` | Named states |

### Device Detection (Auto-Setup)

Devices are discovered by parsing the IHC project XML file:

| Device Type | Product Identifiers | Resource Node |
|-------------|---------------------|---------------|
| Binary Sensor (Contact) | `_0x2109` | `dataline_input` |
| Binary Sensor (PIR) | `_0x210e` | `dataline_input[1]` |
| Binary Sensor (Smoke) | `_0x210a` | `dataline_input` |
| Binary Sensor (Leak) | `_0x210c` | `dataline_input` |
| Sensor (Temperature) | `_0x2124` | `resource_temperature` |
| Sensor (Humidity) | `_0x2135` | `resource_humidity_level` |
| Sensor (Lux) | `_0x2136` | `resource_light` |
| Light (Dimmer) | `_0x4301`-`_0x4308` | `airlink_dimming` |
| Light (Relay) | `_0x2202` | `dataline_output` |
| Switch (Relay) | `_0x4201`-`_0x4204` | `airlink_relay` |
| Switch (Outlet) | `_0x2201` | `dataline_output` |
| Push Button (4-btn) | `_0x4102` | `airlink_input` |
| Push Button (6-btn) | `_0x4103` | `airlink_input` |

### Polling & Notifications

- **Preferred:** Event-driven via `waitForResourceValueChanges()` (long-polling)
- **Fallback:** Periodic polling every 30 seconds
- State sync on capability changes

---

## File Structure

```
├── lib/
│   ├── ihc-api.js           # SOAP client, authentication, requests
│   ├── ihc-project.js       # Project XML parser
│   ├── device-types.js      # Product ID to device type mappings
│   └── constants.js         # Shared constants
├── drivers/
│   ├── light/               # Dimmable and relay lights
│   ├── switch/              # Smart switches and outlets
│   ├── binary-sensor/       # Door/window, motion, smoke, leak
│   └── sensor/              # Temperature, humidity, lux
├── .homeycompose/           # Homey Compose config
│   ├── app.json             # App manifest
│   ├── capabilities/        # Custom capabilities
│   ├── discovery/           # Device discovery
│   └── flow/                # Flow cards
└── locales/                 # Translations
```

---

## Reference Materials

- **Homey SDK Docs:** `ref/apps.developer.homey.app/`
- **Python IHC SDK:** `ref/PythonIhcSdk/`
- **Home Assistant Integration:** `ref/homeassistant-ihc/`
- **IHC Controller Docs:** `ref/IHC Controller.md`

---

## Testing

### With Real Hardware

1. Need LK IHC Controller on local network
2. Obtain controller IP address
3. Use IHC Visual or equivalent to get resource IDs
4. Credentials: IHC controller username/password

### Without Hardware

```bash
# Validate structure
npx homey app validate

# Check manifest for publishing
npx homey app validate --level publish
```

---

## Publishing

### From GitHub Actions

- Push tag `v*.*.*` triggers publish workflow
- Requires `HOMEY_PAT` secret

### Manual

```bash
npx homey app publish
```

---

## Common Issues

- **Connection failed:** Check controller IP and credentials
- **SOAP timeout:** Controller may be processing; implement retry logic
- **Resource not found:** Verify resource ID from project file (hex → decimal)
- **SSL errors (v3+):** Ensure certificate handling is configured

---

## Git Workflow

### Remote

```
git@github-personal:melmdk/io.github.melmdk.lk_ihc.git
```

### Branches

- `main` - Production-ready code
- `develop` - Integration branch for features
- `feat/*` - Feature branches
- `fix/*` - Bug fix branches

### Pull Requests

- Create PR against `develop` for features
- Create PR against `main` for hotfixes
- Ensure `npx homey app validate` passes before merging
- Use squash merge with conventional commit message

### Version Management

Version is defined in multiple files:

| File | Role |
|------|------|
| `.homeycompose/app.json` | **Source of truth** - edit this file |
| `app.json` | Generated by `homey app build` - do not edit |
| `package.json` | Should match app version |

When bumping version, update `.homeycompose/app.json` and `package.json` manually. The `app.json` will be regenerated during build/publish.

### Releases

1. Merge `develop` into `main`
2. Update version in `.homeycompose/app.json` and `package.json`
3. Create tag: `git tag v1.0.0`
4. Push tag: `git push origin v1.0.0`
5. GitHub Action publishes to Homey App Store

---

## Git Configuration

**Author:**
- Name: Martin Lindberg Mogensen
- Email: martin@melm.dk

---

## Secrets Required

| Secret | Description |
|--------|-------------|
| `HOMEY_PAT` | Homey Personal Access Token for publishing |

Generate at: https://tools.developer.homey.app/

---

## Changelog

All notable changes to this project will be documented in this section.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

### [Unreleased]

#### Added
- Wireless push button support (`_0x4102` 4-btn, `_0x4103` 6-btn) as binary sensors
- Long press flow trigger (button held >1 second)
- Double press flow trigger (two presses within 500ms)
- Improved device naming: `{Group} - {DeviceType}` format
- Comprehensive README.md with full documentation
- Credits to Python IHC SDK (ihcsdk) and Home Assistant IHC integration
- SVG icons for all drivers (icon.svg in assets folder)
- Product-specific icons during pairing (dimmer/relay, outlet/relay, 4-btn/6-btn)
- Auto-connect on app startup using saved credentials
- Connection health monitoring (checks every 5 minutes)
- Automatic reconnection on session expiry or connection loss

#### Fixed
- Push button notifications not working (XML format mismatch with IHC controller)
- Connection errors after ~1 hour due to session expiry not being detected
- Notification loop stopping without triggering reconnection
- Batch polling silently failing without recovery
- App restart not reconnecting to controller

#### Changed
- Device names now include room/group from IHC project
- Custom node names from IHC project are preserved
- ESLint configuration updated for TypeScript and Node.js 16+
- Pairing now shows product-appropriate icons per device type
- Pairing flow simplified: removed redundant login screen (uses app settings credentials)
- Improved session expiry detection in IHC API

#### Removed
- README.txt (replaced by README.md)

### [0.9.0] - 2026-01-15

#### Added
- Initial release
- Light driver (dimmable and relay)
- Switch driver (relay and outlet)
- Binary sensor driver (contact, motion, smoke, leak)
- Sensor driver (temperature, humidity, luminance)
- SOAP API client with session handling
- Long-polling for real-time updates
- Batch polling fallback (30s interval)
- Auto-discovery from IHC project XML
- Flow cards (triggers, conditions, actions)
- App settings page with connection test
- Event-driven updates via `waitForResourceValueChanges()`
- Initial sync on device startup
- Automatic re-authentication on session expiry
- Retry logic for transient errors
