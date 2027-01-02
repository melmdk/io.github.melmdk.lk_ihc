# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.10.3] - 2027-01-02

### Fixed
- A dimmable light that is off now lights up when it is set to a level, such as 10%. The level alone did not turn it on, so the light is turned on first and set to the level a moment later.
- The full level a light passes while it is turned on that way is not shown in Homey, where the slider could stay at 100%

## [0.10.1] - 2026-12-28

### Changed
- New name, icon, pictures and texts for the Homey App Store. The app is now in English only.

## [0.10.0] - 2026-12-27

### Added
- Flow card "Press button" for push buttons: presses the chosen button on the IHC controller for 0.2 to 8 seconds, so a flow can dim up or down. The button is released again even if the controller does not answer the first time.
- Signal strength for wireless lights, relays and push buttons, read from the controller every hour
- Low battery is also read from the controller's list of wireless devices, not only from its log

### Fixed
- A new address, username or password in the settings is used at once. The app kept the old login until it was restarted.
- An older poll answer no longer replaces a change that arrived while the poll was under way
- "Set IHC resource value" works for on/off and decimal resources, and it and "Pulse IHC resource" now fail in the flow when the controller does not take the value
- PIR sensors (`_0x210e`) are added with their motion input. The second input was used. For sensors already added, change the resource ID in the device settings.
- A resource ID changed in the device settings is kept when the app restarts
- Magnet contacts (`_0x2109`) are added with "Invert value" on, as they are on while closed. Contacts already added keep their setting.
- The "Reset battery warning" box is unticked after use, so it can be used again
- Leak and light detectors found in the project show their alarm
- Generic binary sensors no longer lose and regain their alarm at every start
- The first change of a switch or binary sensor after the app starts fires its flow trigger
- A low battery warning from before a restart is cleared when the battery is fine again, and a warning is no longer given to a push button with a similar name
- Values containing the word "default" no longer make the app log in again

### Changed
- New device icons and pictures, drawn for this app
- The app polls all values every 5 minutes while real-time updates work, and every 30 seconds when they do not

### Removed
- The "Polling interval" device setting, which had no effect

## [0.9.7] - 2026-12-27

### Fixed
- Turning on a dimmable light with the slider no longer sometimes sets it to 100%. Homey sends "on" and the chosen level together, and the app wrote both to the controller, so "on" (100%) could win.
- The "Set brightness" flow card now changes the light itself. It only changed the value shown in Homey.

## [0.9.6] - 2026-10-28

### Fixed
- A quick tap on a wireless push button no longer also fires a long press a second later, and two quick taps are one double press without a long press after it
- Devices that start while the app is logging in again in the background are no longer shown as "Not connected to IHC controller" until the next 30-second poll, and a new resource ID in a device's settings is still checked on the controller during a background login (saving waits at most 10 seconds for it)
- Turning devices on or off and the flow cards no longer fail with "Not connected to IHC controller" for up to 30 seconds when a reconnect overlaps a background login that fails
- Only one reconnect runs at a time. Two reconnects starting together could leave one retrying every 30 seconds for as long as the app ran.
- While the app is logging in again in the background, adding a device no longer starts an extra reconnect, and real-time updates and the hourly battery check are no longer skipped
- Deleted devices are no longer subscribed to state changes after the app logs in again

### Changed
- The settings page shows generic examples for the controller address and username
- Housekeeping: lint clean-up, the hardware test script reads its login from the environment, accurate developer docs and release notes

## [0.9.5] - 2026-10-27

### Fixed
- The first button press after a reconnect is no longer lost. If the controller dropped the old session just after the app reconnected, the old real-time update loop picked up the press and threw it away.
- The app no longer starts a second, full reconnect while it is already logging in again in the background (the 30-second poll and the 5-minute connection check used to do this)
- When the controller keeps sending a real-time update answer the app cannot read (such as an error reported as success), the app now waits 2 to 10 seconds between attempts and reconnects after 5 failures instead of logging in again and again
- Turning a light or switch on or off, dimming, and the flow cards now wait for every login in progress, so they no longer fail with "Not connected to IHC controller" when a reconnect overlaps a background login

## [0.9.4] - 2026-10-27

### Fixed
- Automations no longer need to be pressed twice after a reconnect or restart. When the app logged in to the IHC controller again in the background, it stopped receiving state changes, so push-button presses were lost and lights and switches showed a stale state until the next 30-second poll. The app now re-subscribes to state changes after every login.
- Only one real-time update loop runs after repeated reconnects (each reconnect used to add another one)
- When the controller cannot be reached, the app now waits 2 to 10 seconds between attempts and reconnects after 5 failures instead of retrying in a tight loop
- Turning a light or switch on or off, and the "pulse resource" and "set resource value" flow cards, now wait for a login in progress instead of failing with "Not connected to IHC controller"

### Added
- Log lines "Re-authenticated with IHC controller (reason: ...)" and "Re-enabled notifications for N resources" to confirm reconnects in the Homey app log
- Automated tests against an in-memory IHC controller (`npm test`)

## [0.9.3] - 2026-02-08

### Changed
- Device initial sync batched into single SOAP call via DataLoader pattern (was N individual calls)
- Concurrent re-authentication attempts coalesced into shared promise (was broken boolean mutex)
- Errors in project parser now propagate to callers instead of being silently swallowed
- App archive reduced from 7.37 MB to ~4.4 MB (40% smaller)

### Fixed
- Push button notifications not registering after startup (notification re-enablement accidentally removed)
- Concurrent requests failing silently during re-authentication
- Device startup blocking on sequential resource value requests

### Removed
- Unused xml2js browser bundle (3.3 MB) from app archive
- Test file, docs, and dev files from app archive

## [0.9.2] - 2026-02-08

### Fixed
- Notification loop not restarting after reconnection, causing push button events to stop working

## [0.9.1] - 2026-02-08

### Added
- Wireless push button support (`_0x4102` 4-btn, `_0x4103` 6-btn) as binary sensors
- Long press flow trigger (button held >1 second)
- Double press flow trigger (two presses within 500ms)
- Button number selector in flow triggers (autocomplete, adapts to 4/6-button devices)
- Reset battery warning in device settings (clears alarm after battery replacement)
- Improved device naming: `{Group} - {DeviceType}` format
- Comprehensive README.md with full documentation
- CHANGELOG.md
- Credits to Python IHC SDK (ihcsdk) and Home Assistant IHC integration
- SVG icons for all drivers (icon.svg in assets folder)
- Product-specific icons during pairing (dimmer/relay, outlet/relay, 4-btn/6-btn)
- Auto-connect on app startup using saved credentials
- Connection health monitoring (checks every 5 minutes)
- Automatic reconnection on session expiry or connection loss

### Fixed
- Push button notifications not working (XML format mismatch with IHC controller)
- Battery warnings persisting after battery replacement (now only considers last 48h)
- Connection errors after ~1 hour due to session expiry not being detected
- Notification loop stopping without triggering reconnection
- Batch polling silently failing without recovery
- App restart not reconnecting to controller

### Changed
- Device names now include room/group from IHC project
- Custom node names from IHC project are preserved
- ESLint configuration updated for TypeScript and Node.js 16+
- Pairing now shows product-appropriate icons per device type
- Pairing flow simplified: removed redundant login screen (uses app settings credentials)
- Improved session expiry detection in IHC API

### Removed
- README.txt (replaced by README.md)

## [0.9.0] - 2026-01-15

### Added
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
