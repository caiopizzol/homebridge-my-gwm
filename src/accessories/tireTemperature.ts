import type { PlatformAccessory, Service } from 'homebridge'
import type { GWMPlatform } from '../platform.js'

export type TirePosition = 'frontLeft' | 'frontRight' | 'rearLeft' | 'rearRight'

const TIRE_NAMES: Record<TirePosition, string> = {
  frontLeft: 'Front Left',
  frontRight: 'Front Right',
  rearLeft: 'Rear Left',
  rearRight: 'Rear Right',
}

export class TireTemperatureAccessory {
  private service: Service

  constructor(
    private readonly platform: GWMPlatform,
    private readonly accessory: PlatformAccessory,
    position: TirePosition,
  ) {
    const tireName = TIRE_NAMES[position]

    this.accessory
      .getService(this.platform.Service.AccessoryInformation)
      ?.setCharacteristic(this.platform.Characteristic.Manufacturer, 'GWM')
      .setCharacteristic(this.platform.Characteristic.Model, `${tireName} Tire Temperature`)
      .setCharacteristic(this.platform.Characteristic.SerialNumber, this.platform.config.vin)

    this.service =
      this.accessory.getService(this.platform.Service.TemperatureSensor) ??
      this.accessory.addService(this.platform.Service.TemperatureSensor)

    this.service.setCharacteristic(this.platform.Characteristic.Name, `${tireName} Tire Temp`)

    this.platform.bindReading(
      this.service.getCharacteristic(this.platform.Characteristic.CurrentTemperature),
      (status) => status.tireTemperatures[position],
      (celsius) => Math.max(-270, Math.min(100, celsius)),
    )
  }
}
