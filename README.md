# Homebridge GWM Vehicle

Control the doors, trunk and A/C of a GWM vehicle through Apple HomeKit. This plugin uses the Brazilian My GWM service.

## Installation

Search for GWM in the Homebridge UI or run `npm install homebridge-my-gwm`. Enter your My GWM email, password, VIN and remote command PIN.

For manual setup, add an object with `"platform": "GWMVehicle"` to the `platforms` array in Homebridge’s `config.json`. The [configuration schema](https://github.com/caiopizzol/homebridge-my-gwm/blob/main/config.schema.json) lists the field names and options.

## Reading vehicle data

HomeKit shows battery percentages as humidity and range, odometer and tire pressure as light readings. Read distances in kilometres. Pressure defaults to psi. Set `tirePressureUnit` to `kPa` or `bar` to change it. The A/C displays the cooling target in place of a cabin temperature reading.

HomeKit reads the last successful report. Polling defaults to 15 minutes. Older settings below five minutes now poll every five minutes. Failed refreshes leave the previous reading in place. Check the car directly for safety-critical decisions.

An accepted command schedules a status check about a minute later. Acceptance alone cannot confirm that the vehicle carried out the command. Wait 60 seconds between commands.

Use the vehicle’s plan meter to check billed data. The `GWM API usage` log estimates status response sizes and omits other requests and network overhead.

## Troubleshooting

A healthy child bridge can hide a failed login. Look for `Status polling started` in the Homebridge log. For HTTP 418, pause retries and verify access in My GWM before restarting Homebridge. If commands fail, check the remote command PIN and the car’s cellular connection.

## Development

Use Node.js 24.11 or later in the 24.x series and the pnpm version pinned in `package.json`. Run `pnpm install --frozen-lockfile`, then `pnpm run check`, `pnpm run typecheck` and `pnpm test`. The tests load the plugin built by Vite+. Use `pnpm run watch` to rebuild as you edit.

## Credits

Based on [hassio-haval-h6-to-mqtt](https://github.com/havaleiros/hassio-haval-h6-to-mqtt) for Home Assistant.
