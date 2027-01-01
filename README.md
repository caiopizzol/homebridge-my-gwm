<p align="center"><img src="assets/homebridge-my-gwm.svg" width="80" height="80" alt=""></p>
<h1 align="center">Homebridge My GWM</h1>
<p align="center">Control the locks, trunk and A/C in Apple Home with My GWM Brazil.</p>
<p align="center">
  <a href="https://www.npmjs.com/package/homebridge-my-gwm"><img src="https://img.shields.io/npm/v/homebridge-my-gwm" alt="Latest npm version"></a>
  <a href="https://homebridge.io/"><img src="https://img.shields.io/npm/dependency-version/homebridge-my-gwm/peer/homebridge" alt="Homebridge 1.8 or later, or 2.x"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/node/v/homebridge-my-gwm" alt="Node.js 20 or later"></a>
</p>

## Set up Homebridge

1. Install `homebridge-my-gwm` under **Plugins**. For global Homebridge installs, you can also run `npm install -g homebridge-my-gwm`.
2. Enter your My GWM email, password, VIN and remote command PIN.
3. Save and restart Homebridge. Look for `status_successes=1` in the first usage report to confirm a vehicle reading. If Node.js rejects the client certificate chain, update Homebridge’s Node.js runtime to 22.24.0 or 24.24.0.

For manual setup, add a [platform entry](https://github.com/caiopizzol/homebridge-my-gwm/blob/main/config.schema.json) with `"platform": "GWMVehicle"` to `platforms` in `config.json`. Quote the PIN. Set `tirePressureUnit` to `kPa` or `bar` to change units.

## Read vehicle data in Apple Home

| Vehicle data           | What Home shows     | How to read the value     |
| ---------------------- | ------------------- | ------------------------- |
| Main and 12V batteries | Humidity (%)        | Battery charge (%)        |
| Range and odometer     | Light level (lux)   | Distance in km            |
| Tire pressure          | Light level (lux)   | psi (default), kPa or bar |
| A/C temperature        | Current temperature | Cooling target            |

Homebridge checks vehicle status every 15 minutes by default (5 minutes minimum). Home keeps the last reading if a check fails, and shows **No Response** for a value the car did not report. GWM code **607012** pauses checks for an hour or until GWM accepts a command or the plugin restarts. If GWM cannot be reached at startup, the controls return an error until a later check or command signs in. If sign-in returns **308103** or **HTTP 418**, the plugin stops trying to sign in. Check access in My GWM, complete any verification it offers, then restart Homebridge to retry.

**Wait 60 seconds between commands.** Homebridge checks again a minute after My GWM accepts a command. For safety, verify the result at the car.

Based on [hassio-haval-h6-to-mqtt](https://github.com/havaleiros/hassio-haval-h6-to-mqtt). This plugin’s MIT license does not cover the client certificate and key in `certs/`, which belong to GWM.
