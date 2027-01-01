import type { PlatformAccessory, Service } from 'homebridge'
import type { GWMPlatform } from '../platform.js'

export type WindowStatusKey =
  | 'windowFrontLeftClosed'
  | 'windowFrontRightClosed'
  | 'windowRearLeftClosed'
  | 'windowRearRightClosed'
  | 'sunroofClosed'

export class WindowSensorAccessory {
  private service: Service

  constructor(
    private readonly platform: GWMPlatform,
    private readonly accessory: PlatformAccessory,
    statusKey: WindowStatusKey,
    displayName: string,
  ) {
    this.accessory
      .getService(this.platform.Service.AccessoryInformation)
      ?.setCharacteristic(this.platform.Characteristic.Manufacturer, 'GWM')
      .setCharacteristic(this.platform.Characteristic.Model, 'Vehicle Window')
      .setCharacteristic(this.platform.Characteristic.SerialNumber, this.platform.config.vin)

    this.service =
      this.accessory.getService(this.platform.Service.ContactSensor) ??
      this.accessory.addService(this.platform.Service.ContactSensor)

    this.service.setCharacteristic(this.platform.Characteristic.Name, displayName)

    this.platform.bindReading(
      this.service.getCharacteristic(this.platform.Characteristic.ContactSensorState),
      (status) => status[statusKey],
      (detected) =>
        detected
          ? this.platform.Characteristic.ContactSensorState.CONTACT_DETECTED
          : this.platform.Characteristic.ContactSensorState.CONTACT_NOT_DETECTED,
    )
  }
}
