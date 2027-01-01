export interface GWMConfig {
  username: string
  password: string
  vin: string
  pin: string
  refreshInterval?: number
  acTemperature?: number
  acDuration?: number
}

export interface AuthTokens {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

export interface SensorData {
  code: number | string
  value: string
}

export interface VehicleStatusResponse {
  code?: string
  message?: string
  data: {
    items: SensorData[]
    latitude?: string
    longitude?: string
    hyEngSts?: string
  }
}

export interface TireData {
  frontLeft?: number
  frontRight?: number
  rearLeft?: number
  rearRight?: number
}

export interface VehicleStatus {
  doorLocked?: boolean
  trunkClosed?: boolean
  batteryLevel?: number
  isCharging?: boolean
  acOn?: boolean
  windowFrontLeftClosed?: boolean
  windowFrontRightClosed?: boolean
  windowRearLeftClosed?: boolean
  windowRearRightClosed?: boolean
  sunroofClosed?: boolean
  latitude?: number
  longitude?: number
  lastUpdated: Date
  evRange?: number
  gasRange?: number
  fuelLevel?: number
  auxiliaryBattery?: number
  odometer?: number
  chargerConnected?: boolean
  tirePressures: TireData
  tireTemperatures: TireData
}

export interface CommandResult {
  result: boolean
  message?: string
  code?: string
  description?: string
}

export interface LastCommand {
  seqNo: string
  timestamp: number
}

export interface ApiUsageStats {
  loginRequests: number
  statusRequests: number
  statusSuccesses: number
  statusFailures: number
  statusResponseBytes: number
  commandRequests: number
  commandSuccesses: number
  commandFailures: number
  commandResultRequests: number
  lastStatusRequestAt?: Date
  lastStatusSuccessAt?: Date
}

export type TirePressureUnit = 'psi' | 'kPa' | 'bar'

export type DoorAction = 'OPEN' | 'CLOSE'
export type TrunkAction = 'OPEN' | 'CLOSE'
export type ACAction = 'ON' | 'OFF'
