LK IHC Control for Homey

Native integration for LK IHC (Intelligent House Control) systems with Homey Pro.

Also compatible with:
- ELKO Living System (Norway/Sweden)

SUPPORTED DEVICES
-----------------
- Dimmable Lights (0-100%)
- Relay Lights (on/off)
- Switches and Outlets
- Binary Sensors (door/window, motion, smoke, leak)
- Analog Sensors (temperature, humidity, luminance)

FEATURES
--------
- Automatic device discovery from IHC project
- Real-time state updates via IHC notifications
- Batch polling fallback for reliability
- Flow triggers for state changes
- Flow conditions for device states
- Flow actions for brightness control and resource pulsing
- Session auto-reconnection
- Resource ID validation

REQUIREMENTS
------------
- LK IHC Controller with network access
- Controller IP address and login credentials
- Homey Pro (local platform)

SETUP
-----
1. Install the app on your Homey
2. Go to App Settings and enter your IHC Controller URL (e.g., http://192.168.1.100)
3. Add devices using the pairing wizard
4. Enter your IHC username and password
5. Select devices from the discovered list, or add manually using resource IDs

FINDING RESOURCE IDs
--------------------
Resource IDs can be found in:
- LK IHC Visual software (project file)
- Exported IHC project XML
- IHC controller web interface

FLOW CARDS
----------
Triggers:
- Light turned on/off
- Switch turned on/off
- Binary sensor triggered/cleared

Conditions:
- Light is on/off
- Switch is on/off
- Binary sensor is active
- Sensor value above threshold

Actions:
- Set light brightness
- Pulse IHC resource
- Set IHC resource value

SUPPORT
-------
For issues and feature requests, contact: martin@melm.dk

VERSION HISTORY
---------------
v1.0.0 - Initial release
- Full device support (lights, switches, sensors)
- Automatic device discovery
- Real-time notifications
- Flow card support
