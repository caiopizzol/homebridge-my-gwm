<p align="center"><img src="assets/homebridge-my-gwm.svg" width="80" height="80" alt=""></p>
<h1 align="center">Homebridge My GWM</h1>
<p align="center">Control the locks, trunk and A/C in Apple Home with My GWM Brazil.</p>
<p align="center">
  <a href="https://www.npmjs.com/package/homebridge-my-gwm"><img src="https://img.shields.io/npm/v/homebridge-my-gwm" alt="Latest npm version"></a>
  <a href="https://homebridge.io/"><img src="https://img.shields.io/npm/dependency-version/homebridge-my-gwm/peer/homebridge" alt="Supported Homebridge versions"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/node/v/homebridge-my-gwm" alt="Supported Node.js versions"></a>
</p>

## Set up Homebridge

1. In **Plugins**, search for `homebridge-my-gwm` and install it.
2. Enter your My GWM email, password, VIN and remote command PIN.
3. Save and restart Homebridge. Look for `Status polling started` in the log to confirm sign-in.

For manual setup, add an entry with `"platform": "GWMVehicle"` to `platforms` in `config.json`. Use the [configuration schema](https://github.com/caiopizzol/homebridge-my-gwm/blob/main/config.schema.json) and quote the PIN.

## Read vehicle data in Apple Home

| Vehicle data           | How it appears in Home                                    |
| ---------------------- | --------------------------------------------------------- |
| Main and 12V batteries | Humidity sensors showing charge (%)                       |
| Range and odometer     | Light sensors showing distance (km)                       |
| Tire pressure          | Light sensors in psi (default), kPa or bar                |
| A/C temperature        | The cooling target, even in the current temperature field |

Homebridge checks vehicle status every 15 minutes by default (5 minutes minimum). If a check fails, Home keeps the last reading.

**Wait 60 seconds between commands.** Homebridge checks again a minute after My GWM accepts a command. For safety, verify the result at the car.

Based on [hassio-haval-h6-to-mqtt](https://github.com/havaleiros/hassio-haval-h6-to-mqtt).
