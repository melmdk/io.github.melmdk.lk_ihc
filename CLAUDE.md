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

# Run the tests (in-memory fake IHC controller, no hardware needed)
npm test

# Lint (0 errors expected)
npm run lint

# Type-check and compile
npm run build

# Validate app structure at the level CI uses
npx homey app validate --level verified

# Build the app into .homeybuild/ (regenerates app.json)
npx homey app build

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
| AirlinkManagementService | `/ws/AirlinkManagementService` | Signal and battery of wireless devices |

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
| Binary Sensor (PIR alarm) | `_0x210f` | `dataline_input` |
| Binary Sensor (Smoke) | `_0x210a` | `dataline_input` |
| Binary Sensor (Leak) | `_0x210c` | `dataline_input` |
| Binary Sensor (Light detector) | `_0x2110` | `dataline_input` |
| Sensor (Temperature) | `_0x2124` | `resource_temperature` |
| Sensor (Humidity) | `_0x2135` | `resource_humidity_level` |
| Sensor (Lux) | `_0x2136` | `resource_light` |
| Light (Dimmer) | `_0x4301`-`_0x4308`, `_0x4401`, `_0x4402`, `_0x4406`, `_0x4410` | `airlink_dimming` |
| Light (Relay) | `_0x4202`, `_0x4403`, `_0x4404` | `airlink_relay` |
| Light (Relay) | `_0x2202` | `dataline_output` |
| Switch (Relay) | `_0x4201`, `_0x4203`, `_0x4204` | `airlink_relay` |
| Switch (Outlet) | `_0x2201` | `dataline_output` |
| Push Button (4-btn) | `_0x4102` | `airlink_input` |
| Push Button (6-btn) | `_0x4103` | `airlink_input` |

The full mapping is in `lib/device-types.ts`.

### Polling & Notifications

- **Preferred:** Event-driven via `waitForResourceValueChanges()` (long-polling, `lib/notification-loop.ts`)
- **Safety net:** Polling every 5 minutes, or every 30 seconds while notifications do not work. A poll is due at once after a new login, and a change reported during a read wins over its answer (`lib/value-changes.ts`)
- Battery and signal of wireless devices every hour (`getDetectedDeviceList`), matched by the serial number in the project (`lib/airlink.ts`)
- State sync on capability changes
- Every login opens a new controller session, and subscriptions belong to the session: `IhcApi` re-subscribes the registered resources after every (re)authentication
- A failed request re-authenticates silently; commands and connection checks wait for a login in progress (`IhcApi.ready()`) instead of treating it as a lost connection
- Health check every 5 minutes; a lost session starts one reconnect at a time (`lib/reconnect-scheduler.ts`), retried every 30 seconds

---

## File Structure

```
├── app.ts                    # App: device registration, polling, health check, reconnect, flow cards
├── api.ts                    # Settings page API (connection test)
├── lib/
│   ├── ihc-api.ts            # SOAP client: login, silent re-auth, re-subscribe, requests
│   ├── ihc-transport.ts      # HTTP transport (injected; tests use a fake controller)
│   ├── ihc-project.ts        # Project XML download and parser
│   ├── ihc-types.ts          # Shared types
│   ├── notification-loop.ts  # Long-poll loop for runtime-value notifications
│   ├── connection-check.ts   # Whether to reconnect (waits for logins in progress); readyWithin() for bounded waits
│   ├── reconnect-scheduler.ts # One reconnect at a time, retried on an interval
│   ├── value-changes.ts      # Changes reported while a read was under way
│   ├── resource-hold.ts      # Press, wait and release (pulse, "Press button")
│   ├── airlink.ts            # Serial numbers and signal of wireless devices
│   ├── battery-status.ts     # Battery warnings in the log to devices
│   ├── device-resources.ts   # Resource IDs of the registered devices
│   ├── device-types.ts       # Product ID to device type mappings
│   ├── product-images.ts     # Product ID to pairing image mappings
│   └── constants.ts          # Shared constants
├── drivers/
│   ├── light/               # Dimmable and relay lights
│   ├── switch/              # Smart switches and outlets
│   ├── binary-sensor/       # Door/window, motion, smoke, leak
│   ├── sensor/              # Temperature, humidity, lux
│   └── push-button/         # Wireless push buttons (press, long press, double press)
├── test/                    # node:test suite (npm test), compiled to .test-build/ with lib/ and drivers/
│   └── helpers/             # In-memory fake IHC controller (fake-ihc.ts), Homey stub for driver tests (homey-stub.ts)
├── scripts/
│   └── test-ihc.ts          # Manual check against a real controller (not in the app archive)
├── settings/                # App settings page
├── plans/                   # Plans; plans/archive/ when complete
├── .homeycompose/           # Homey Compose config
│   ├── app.json             # App manifest (source of truth for the version)
│   ├── capabilities/        # Custom capabilities (button_btn1-6)
│   └── flow/                # Flow cards (actions, conditions, triggers)
├── .homeychangelog.json     # Release notes shown in the Homey App Store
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
5. `scripts/test-ihc.ts` checks login, reads, a write and the project download (credentials from the environment, never in the file):

```bash
npx tsc -p tsconfig.test.json
IHC_URL=http://<controller> IHC_USERNAME=<user> IHC_PASSWORD=<password> node .test-build/scripts/test-ihc.js
```

### Without Hardware

```bash
# Unit and integration tests against the in-memory fake controller (test/helpers/fake-ihc.ts)
npm test

# Validate structure at the level CI uses
npx homey app validate --level verified
```

---

## Publishing

### From GitHub Actions

All workflows are in `.github/workflows/`:

- **Validate Homey App** runs on every push and pull request (`homey app validate` at level `verified`)
- **Publish Homey App** is started by hand (Actions → Publish Homey App → Run workflow; `workflow_dispatch`) and publishes the selected branch. Requires the `HOMEY_PAT` secret. Pushing a tag does not publish anything.
- **Update Homey App Version** (also started by hand) bumps the version with a changelog line, commits, tags `vX.Y.Z`, pushes and creates a GitHub release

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

- `main` - Production-ready code (the only long-lived branch)
- `feat/*` - Feature branches
- `fix/*` - Bug fix branches
- `chore/*` - Maintenance branches

### Pull Requests

- Create PRs against `main`
- Ensure `npm test`, `npm run lint` and `npx homey app validate --level verified` pass before merging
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

1. Update version in `.homeycompose/app.json` and `package.json`, then run `npx homey app build` to regenerate `app.json`
2. Add the release to `CHANGELOG.md` and `.homeychangelog.json` (one or two plain sentences for Homey users)
3. Run `npm install --package-lock-only` so `package-lock.json` matches
4. Commit (`chore: release X.Y.Z`) and get it onto `main`
5. Publish: run the **Publish Homey App** workflow, or `npx homey app publish`

Tags are optional: nothing is triggered by them.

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

See [CHANGELOG.md](CHANGELOG.md) for all notable changes.
