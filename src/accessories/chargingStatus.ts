import type { PlatformAccessory, Service } from 'homebridge'
import type { GWMPlatform } from '../platform.js'

export class ChargingStatusAccessory {
  private service: Service

  constructor(
    private readonly platform: GWMPlatform,
    private readonly accessory: PlatformAccessory,
  ) {
    this.accessory
      .getService(this.platform.Service.AccessoryInformation)
      ?.setCharacteristic(this.platform.Characteristic.Manufacturer, 'GWM')
      .setCharacteristic(this.platform.Characteristic.Model, 'Charging Status')
      .setCharacteristic(this.platform.Characteristic.SerialNumber, this.platform.config.vin)

    this.service =
      this.accessory.getService(this.platform.Service.ContactSensor) ??
      this.accessory.addService(this.platform.Service.ContactSensor)

    this.service.setCharacteristic(this.platform.Characteristic.Name, 'Charging')

    this.platform.bindReading(
      this.service.getCharacteristic(this.platform.Characteristic.ContactSensorState),
      (status) => status.isCharging,
      (detected) =>
        detected
          ? this.platform.Characteristic.ContactSensorState.CONTACT_DETECTED
          : this.platform.Characteristic.ContactSensorState.CONTACT_NOT_DETECTED,
    )
  }
}
