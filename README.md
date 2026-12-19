# Homebridge GWM Vehicle

[![npm](https://img.shields.io/npm/v/homebridge-my-gwm)](https://www.npmjs.com/package/homebridge-my-gwm)
[![homebridge](https://img.shields.io/badge/homebridge-%5E1.8.0-purple)](https://homebridge.io)

Control your GWM vehicle (Haval, Ora, Tank) from Apple HomeKit.

## Features

### Controls

| Accessory | HomeKit Service | Actions |
|-----------|-----------------|---------|
| Door Lock | Lock Mechanism | Lock / Unlock |
| Trunk | Lock Mechanism | Open / Close |
| A/C | Heater Cooler | On / Off with temperature |

### Sensors

| Accessory | HomeKit Service | Data |
|-----------|-----------------|------|
| Battery | Humidity Sensor | Battery SOC (%) |
| 12V Battery | Humidity Sensor | Auxiliary battery (%) |
| EV Range | Light Sensor | Electric range (km) |
| Gas Range | Light Sensor | Fuel range (km) |
| Odometer | Light Sensor | Total mileage (km) |
| Charging Status | Contact Sensor | Charging / Not charging |
| Charger Connected | Contact Sensor | Plugged in / Unplugged |
| Windows (x4) | Contact Sensor | Open / Closed |
| Sunroof | Contact Sensor | Open / Closed |
| Tire Pressure (x4) | Light Sensor | Pressure (kPa) |
| Tire Temperature (x4) | Temperature Sensor | Temperature (°C) |

**Total: 23 accessories**

## Installation

```bash
npm install homebridge-my-gwm
```

Or search for "GWM" in the Homebridge UI.

## Configuration

Add to your Homebridge `config.json`:

```json
{
  "platforms": [
    {
      "platform": "GWMVehicle",
      "name": "GWM Vehicle",
      "username": "your-gwm-email",
      "password": "your-gwm-password",
      "vin": "your-vehicle-vin",
      "pin": "your-remote-command-pin",
      "refreshInterval": 900
    }
  ]
}
```

### Configuration Options

| Option | Required | Default | Description |
|--------|----------|---------|-------------|
| `platform` | Yes | - | Must be `GWMVehicle` |
| `name` | No | `GWM Vehicle` | Platform name |
| `username` | Yes | - | Your GWM account email |
| `password` | Yes | - | Your GWM account password |
| `vin` | Yes | - | Vehicle Identification Number |
| `pin` | Yes | - | Remote command PIN (from My GWM app) |
| `refreshInterval` | No | `900` | Status polling interval in seconds (30 to 2,147,483). Values below 300 are raised to 300 at runtime. |
| `tirePressureUnit` | No | `psi` | Tire pressure unit: `psi`, `kPa`, or `bar` |

## Data usage and freshness

After login, the plugin fetches one status report at startup and shares it across all accessories. HomeKit reads use that cache. Polling defaults to 15 minutes. Existing intervals under 5 minutes increase to 5 minutes on upgrade. A failed refresh leaves the previous sample in place, so readings can be older than the polling interval. Check the car directly for safety-critical decisions.

When GWM accepts a door, trunk or A/C command, Homebridge requests one extra status report about a minute later. Commands close together share one follow-up. After each successful refresh, Homebridge sends the reported door, trunk and A/C states to HomeKit, even if the command had a different result. A missing control reading is unavailable. Accepting a command does not confirm that the car carried it out.

Homebridge logs a `GWM API usage` summary after the first status request and every tenth request. Totals reset when the plugin restarts. They include login attempts, status successes and failures, command submissions and result checks. The previous cache age measures time since the last local refresh. GWM may have sampled the vehicle earlier.

`estimated_status_bytes` counts UTF-8 bytes of reserialized JSON or text for status responses returned by the HTTP client. It excludes HTTP errors, headers, transport overhead and other endpoints. Only the vehicle's plan meter can show billed usage.

To compare daily usage, confirm polling has started, record the meter, and check it again after 24 hours with similar driving and multimedia use. A 900-second interval schedules 96 polls per day, compared with 2,880 at the old 30-second minimum. Exclude periods when login or polling failed.

## Usage

Once configured, you can:

- **"Hey Siri, lock my car"** - Lock the doors
- **"Hey Siri, unlock my car"** - Unlock the doors
- **"Hey Siri, turn on the A/C"** - Start climate control
- **View battery level** and **EV/Gas range** in the Home app
- **Monitor tire pressure and temperature** for all 4 tires
- **Check charging status** and charger connection
- **Create automations** based on vehicle state (e.g., notify when charging completes)

## Supported Regions

Currently supports **Brazil** only (GWM Brazil API).

## Rate Limiting

The GWM API enforces a 60-second cooldown between commands. If you send commands too quickly, you'll receive an error message indicating the wait time.

## Troubleshooting

### Authentication Failed
- Check for a polling startup message. Homebridge can show a healthy child bridge even when GWM login failed.
- For HTTP 418, pause retries and verify access in My GWM before restarting.
- Verify your email and password are correct
- Ensure you can log into the My GWM app

### Commands Not Working
- Verify your PIN is correct (same as the My GWM app)
- Wait 60 seconds between commands
- Check that your vehicle has cellular connectivity

### Accessories Not Appearing
- Restart Homebridge after configuration changes
- Check the Homebridge logs for errors

## Development

```bash
# Install dependencies
pnpm install

# Build
pnpm run build

# Watch mode
pnpm run watch

# Link for local testing
pnpm link --global
```

## Credits

Based on the work from [hassio-haval-h6-to-mqtt](https://github.com/havaleiros/hassio-haval-h6-to-mqtt) for Home Assistant.

## License

MIT
