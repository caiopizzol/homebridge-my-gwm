import type {
  API,
  Characteristic,
  CharacteristicValue,
  DynamicPlatformPlugin,
  Logger,
  PlatformAccessory,
  PlatformConfig,
  Service,
} from 'homebridge'
import { AirConditionerAccessory } from './accessories/airConditioner.js'
import { AuxiliaryBatteryAccessory } from './accessories/auxiliaryBattery.js'
import { BatteryAccessory } from './accessories/battery.js'
import { ChargerConnectedAccessory } from './accessories/chargerConnected.js'
import { ChargingStatusAccessory } from './accessories/chargingStatus.js'
import { DoorLockAccessory } from './accessories/doorLock.js'
import { EVRangeAccessory } from './accessories/evRange.js'
import { GasRangeAccessory } from './accessories/gasRange.js'
import { OdometerAccessory } from './accessories/odometer.js'
import { type TirePosition, TirePressureAccessory } from './accessories/tirePressure.js'
import { TireTemperatureAccessory } from './accessories/tireTemperature.js'
import { TrunkAccessory } from './accessories/trunk.js'
import { WindowSensorAccessory, type WindowStatusKey } from './accessories/windowSensor.js'
import { GWMClient } from './api/gwmClient.js'
import type { GWMConfig, TirePressureUnit, VehicleStatus } from './api/types.js'
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js'

type ControlState = 'doorLocked' | 'trunkClosed' | 'acOn'

const COMMAND_REFRESH_DELAY_MS = 60_000
const DEFAULT_REFRESH_INTERVAL_SECONDS = 900
const MIN_REFRESH_INTERVAL_SECONDS = 300
const MAX_REFRESH_INTERVAL_SECONDS = 2_147_483

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

type PlatformSettings = GWMConfig & { tirePressureUnit: TirePressureUnit }

function readConfig(input: Record<string, unknown>): PlatformSettings {
  const unit = input.tirePressureUnit
  return {
    username: text(input.username),
    password: text(input.password),
    vin: text(input.vin),
    pin: text(input.pin),
    refreshInterval: finite(input.refreshInterval),
    acTemperature: finite(input.acTemperature),
    acDuration: finite(input.acDuration),
    tirePressureUnit: unit === 'kPa' || unit === 'bar' ? unit : 'psi',
  }
}

export class GWMPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service
  public readonly Characteristic: typeof Characteristic

  public readonly accessories: Map<string, PlatformAccessory> = new Map()
  private client?: GWMClient
  public readonly config: PlatformSettings
  private vehicleStatus: VehicleStatus | null = null
  private commandRefresh?: NodeJS.Timeout
  private readonly statusListeners: ((status: VehicleStatus) => void)[] = []
  private sunroofRegistered = false
  private polling = false

  constructor(
    public readonly log: Logger,
    config: PlatformConfig,
    public readonly api: API,
  ) {
    this.config = readConfig(config)
    this.Service = api.hap.Service
    this.Characteristic = api.hap.Characteristic

    this.log.debug('Initializing GWM platform')

    this.api.on('shutdown', () => clearTimeout(this.commandRefresh))
    this.api.on('didFinishLaunching', () => {
      void this.discoverDevices()
    })
  }

  getClient(): Pick<GWMClient, 'controlDoors' | 'controlTrunk' | 'controlAC'> {
    if (!this.client) throw new Error('GWM client is not initialized')
    return this.client
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.log.info('Loading accessory from cache:', accessory.displayName)
    this.accessories.set(accessory.UUID, accessory)
  }

  private getRefreshInterval(): number {
    const configured = this.config.refreshInterval ?? DEFAULT_REFRESH_INTERVAL_SECONDS
    const floored = Math.floor(configured)
    if (floored < MIN_REFRESH_INTERVAL_SECONDS) {
      this.log.warn(
        `Configured refreshInterval of ${configured}s is below the minimum. Using ${MIN_REFRESH_INTERVAL_SECONDS}s for polling.`,
      )
    }

    return Math.min(MAX_REFRESH_INTERVAL_SECONDS, Math.max(MIN_REFRESH_INTERVAL_SECONDS, floored))
  }

  getACTemperature(): number {
    return this.config.acTemperature ?? 22
  }

  getACDuration(): number {
    return this.config.acDuration ?? 15
  }

  async discoverDevices(): Promise<void> {
    const gwmConfig = this.config

    if (!gwmConfig.username || !gwmConfig.password || !gwmConfig.vin) {
      this.log.error('Set username, password, and VIN to non-empty strings in config.json.')
      return
    }

    if (!gwmConfig.pin) {
      this.log.error('Set the PIN to a non-empty quoted string in config.json.')
      return
    }

    this.client = new GWMClient(gwmConfig, this.log, this.api.user.storagePath())
    this.registerAccessories(gwmConfig.vin)

    const authenticated = await this.client.authenticate()
    if (!authenticated && this.client.wasSignInRefused()) {
      this.log.error('GWM refused sign-in. Status polling has not started.')
      return
    }

    this.startStatusPolling()
    if (!authenticated) {
      this.log.warn('Could not sign in to GWM. Trying again at the next status check.')
      return
    }

    await this.refreshStatus()
    if (!this.vehicleStatus) {
      this.log.warn('Could not get initial vehicle status')
    }
  }

  private registerAccessories(vin: string): void {
    const accessoryInfos = [
      { id: 'door-lock', name: 'Door Lock', AccessoryClass: DoorLockAccessory },
      { id: 'trunk', name: 'Trunk', AccessoryClass: TrunkAccessory },
      { id: 'ac', name: 'Air Conditioner', AccessoryClass: AirConditionerAccessory },
      { id: 'battery', name: 'Battery', AccessoryClass: BatteryAccessory },
      { id: 'ev-range', name: 'EV Range', AccessoryClass: EVRangeAccessory },
      { id: 'gas-range', name: 'Gas Range', AccessoryClass: GasRangeAccessory },
      { id: 'aux-battery', name: '12V Battery', AccessoryClass: AuxiliaryBatteryAccessory },
      { id: 'odometer', name: 'Odometer', AccessoryClass: OdometerAccessory },
      { id: 'charging-status', name: 'Charging', AccessoryClass: ChargingStatusAccessory },
      { id: 'charger-connected', name: 'Charger', AccessoryClass: ChargerConnectedAccessory },
    ]

    for (const info of accessoryInfos) {
      const uuid = this.api.hap.uuid.generate(`${vin}-${info.id}`)
      const displayName = `GWM ${info.name}`

      let accessory = this.accessories.get(uuid)

      if (!accessory) {
        this.log.info('Adding new accessory:', displayName)
        accessory = new this.api.platformAccessory(displayName, uuid)
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory])
        this.accessories.set(uuid, accessory)
      }

      new info.AccessoryClass(this, accessory)
    }

    const windowSensors = [
      { id: 'window-fl', name: 'Front Left Window', key: 'windowFrontLeftClosed' as const },
      { id: 'window-fr', name: 'Front Right Window', key: 'windowFrontRightClosed' as const },
      { id: 'window-rl', name: 'Rear Left Window', key: 'windowRearLeftClosed' as const },
      { id: 'window-rr', name: 'Rear Right Window', key: 'windowRearRightClosed' as const },
    ]

    for (const sensor of windowSensors) {
      const uuid = this.api.hap.uuid.generate(`${vin}-${sensor.id}`)
      this.registerWindowSensor(uuid, sensor.key, sensor.name)
    }
    this.registerReportedSunroof()

    const tirePositions: TirePosition[] = ['frontLeft', 'frontRight', 'rearLeft', 'rearRight']
    const tireNames: Record<TirePosition, string> = {
      frontLeft: 'Front Left',
      frontRight: 'Front Right',
      rearLeft: 'Rear Left',
      rearRight: 'Rear Right',
    }

    for (const position of tirePositions) {
      const pressureUuid = this.api.hap.uuid.generate(`${vin}-tire-pressure-${position}`)
      const pressureName = `GWM ${tireNames[position]} Tire Pressure`

      let pressureAccessory = this.accessories.get(pressureUuid)
      if (!pressureAccessory) {
        this.log.info('Adding new accessory:', pressureName)
        pressureAccessory = new this.api.platformAccessory(pressureName, pressureUuid)
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [pressureAccessory])
        this.accessories.set(pressureUuid, pressureAccessory)
      }
      new TirePressureAccessory(this, pressureAccessory, position)

      const tempUuid = this.api.hap.uuid.generate(`${vin}-tire-temp-${position}`)
      const tempName = `GWM ${tireNames[position]} Tire Temp`

      let tempAccessory = this.accessories.get(tempUuid)
      if (!tempAccessory) {
        this.log.info('Adding new accessory:', tempName)
        tempAccessory = new this.api.platformAccessory(tempName, tempUuid)
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [tempAccessory])
        this.accessories.set(tempUuid, tempAccessory)
      }
      new TireTemperatureAccessory(this, tempAccessory, position)
    }
  }

  private registerWindowSensor(uuid: string, key: WindowStatusKey, name: string): void {
    const displayName = `GWM ${name}`
    let accessory = this.accessories.get(uuid)

    if (!accessory) {
      this.log.info('Adding new accessory:', displayName)
      accessory = new this.api.platformAccessory(displayName, uuid)
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory])
      this.accessories.set(uuid, accessory)
    }

    new WindowSensorAccessory(this, accessory, key, name)
  }

  private registerReportedSunroof(): void {
    if (this.sunroofRegistered) return
    const uuid = this.api.hap.uuid.generate(`${this.config.vin}-sunroof`)
    const reported = this.vehicleStatus?.sunroofClosed !== undefined
    if (!reported && !this.accessories.has(uuid)) return
    this.sunroofRegistered = true
    this.registerWindowSensor(uuid, 'sunroofClosed', 'Sunroof')
  }

  scheduleCommandRefresh(): void {
    this.startStatusPolling()
    clearTimeout(this.commandRefresh)
    this.commandRefresh = setTimeout(() => this.refreshStatus(), COMMAND_REFRESH_DELAY_MS)
  }

  onControlUpdate(key: ControlState, listener: () => void): void {
    this.statusListeners.push((status) => {
      if (status[key] !== undefined) listener()
    })
  }

  getControlState(key: ControlState): boolean {
    return this.getReading((status) => status[key])
  }

  bindReading<T>(
    characteristic: Characteristic,
    select: (status: VehicleStatus) => T | undefined,
    convert: (value: T) => CharacteristicValue,
  ): void {
    characteristic.onGet(() => convert(this.getReading(select)))
    this.statusListeners.push((status) => {
      const value = select(status)
      if (value !== undefined) characteristic.updateValue(convert(value))
    })
  }

  private getReading<T>(select: (status: VehicleStatus) => T | undefined): T {
    const status = this.getVehicleStatus()
    const value = status ? select(status) : undefined
    if (value === undefined) {
      throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
    }
    return value
  }

  private async refreshStatus(): Promise<void> {
    try {
      const status = await this.client?.getStatus()
      if (!status || status === this.vehicleStatus) return
      this.vehicleStatus = status
      this.registerReportedSunroof()
      for (const notify of this.statusListeners) notify(status)
    } catch (err) {
      this.log.error('Status polling failed:', err)
    }
  }

  private startStatusPolling(): void {
    if (this.polling) return
    this.polling = true
    const effectiveIntervalSeconds = this.getRefreshInterval()
    const interval = effectiveIntervalSeconds * 1000

    const timer = setInterval(async () => {
      await this.refreshStatus()
      if (this.vehicleStatus || !this.client?.wasSignInRefused()) return
      clearInterval(timer)
      this.polling = false
      this.log.error('GWM refused sign-in. Status polling has stopped.')
    }, interval)

    this.log.info(`Status polling started (every ${effectiveIntervalSeconds}s)`)
  }

  getVehicleStatus(): VehicleStatus | null {
    return this.vehicleStatus ?? this.client?.getCachedStatus() ?? null
  }
}
