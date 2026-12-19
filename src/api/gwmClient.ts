import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as https from 'node:https'
import * as path from 'node:path'
import axios, { type AxiosInstance } from 'axios'
import type { Logger } from 'homebridge'
import md5 from 'md5'
import {
  API_ENDPOINTS,
  COMMAND_TIMEOUT_MS,
  LOGIN_HEADERS,
  SENSOR_CODES,
  SERVICE_CODES,
  VEHICLE_HEADERS,
} from './constants.js'
import type {
  ACAction,
  ApiUsageStats,
  AuthTokens,
  CommandResult,
  DoorAction,
  GWMConfig,
  LastCommand,
  SensorData,
  TrunkAction,
  VehicleStatus,
  VehicleStatusResponse,
} from './types.js'

const knownSensorCodes = new Set(Object.values(SENSOR_CODES).map(String))

export class GWMClient {
  private readonly config: GWMConfig
  private readonly log: Logger
  private readonly storagePath: string
  private tokens: AuthTokens | null = null
  private deviceId: string
  private httpsAgent: https.Agent
  private lastCommand: LastCommand | null = null
  private cachedStatus: VehicleStatus | null = null
  private readonly usage: ApiUsageStats = {
    loginRequests: 0,
    statusRequests: 0,
    statusSuccesses: 0,
    statusFailures: 0,
    statusResponseBytes: 0,
    commandRequests: 0,
    commandSuccesses: 0,
    commandFailures: 0,
    commandResultRequests: 0,
  }

  constructor(config: GWMConfig, log: Logger, storagePath: string) {
    this.config = config
    this.log = log
    this.storagePath = storagePath
    this.deviceId = this.getOrCreateDeviceId()
    this.httpsAgent = this.createHttpsAgent()
    this.loadTokens()
  }

  private getOrCreateDeviceId(): string {
    const deviceIdPath = path.join(this.storagePath, 'gwm-device-id.txt')
    try {
      if (fs.existsSync(deviceIdPath)) {
        return fs.readFileSync(deviceIdPath, 'utf8').trim()
      }
    } catch {
      // File doesn't exist or can't be read
    }
    const newId = md5(crypto.randomUUID())
    try {
      fs.writeFileSync(deviceIdPath, newId)
    } catch (err) {
      this.log.warn('Could not save device ID:', err)
    }
    return newId
  }

  private createHttpsAgent(): https.Agent {
    const certsDir = path.join(__dirname, '..', '..', 'certs')
    try {
      const cert = fs.readFileSync(path.join(certsDir, 'gwm_general.cer'))
      const key = fs.readFileSync(path.join(certsDir, 'gwm_general.key'))
      const ca = fs.readFileSync(path.join(certsDir, 'gwm_root.cer'))

      return new https.Agent({
        cert,
        key,
        ca,
        rejectUnauthorized: false,
        secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
        ciphers: 'DEFAULT:@SECLEVEL=0',
      })
    } catch (err) {
      this.log.warn('SSL certificates not found, using default agent:', err)
      return new https.Agent({ rejectUnauthorized: false })
    }
  }

  private getTokensPath(): string {
    return path.join(this.storagePath, 'gwm-tokens.json')
  }

  private loadTokens(): void {
    try {
      const data = fs.readFileSync(this.getTokensPath(), 'utf8')
      this.tokens = JSON.parse(data)
    } catch {
      this.tokens = null
    }
  }

  private saveTokens(): void {
    if (this.tokens) {
      try {
        fs.writeFileSync(this.getTokensPath(), JSON.stringify(this.tokens))
      } catch (err) {
        this.log.warn('Could not save tokens:', err)
      }
    }
  }

  private isTokenExpired(): boolean {
    if (!this.tokens) {
      return true
    }
    return Date.now() >= this.tokens.expiresAt - 60000
  }

  private parseJwtExpiration(token: string): number {
    try {
      const payload = token.split('.')[1]
      const decoded = JSON.parse(Buffer.from(payload, 'base64').toString())
      return decoded.exp * 1000
    } catch {
      return Date.now() + 3600000 // Default 1 hour
    }
  }

  async authenticate(): Promise<boolean> {
    if (this.tokens && !this.isTokenExpired()) {
      return true
    }

    this.log.info('Authenticating with GWM...')
    this.usage.loginRequests += 1

    try {
      const response = await axios.post(
        API_ENDPOINTS.login,
        {
          account: this.config.username,
          password: md5(this.config.password),
          deviceid: this.deviceId,
        },
        {
          headers: {
            ...LOGIN_HEADERS,
            'Content-Type': 'application/json',
          },
          httpsAgent: this.httpsAgent,
        },
      )

      if (response.data?.data?.accessToken) {
        this.tokens = {
          accessToken: response.data.data.accessToken,
          refreshToken: response.data.data.refreshToken,
          expiresAt: this.parseJwtExpiration(response.data.data.accessToken),
        }
        this.saveTokens()
        this.log.info('Authentication successful')
        return true
      }

      this.log.error('Authentication failed: No token in response')
      return false
    } catch (err: unknown) {
      const axiosErr = err as { response?: { status?: number; data?: unknown }; message?: string }
      if (axiosErr.response) {
        this.log.error(`Authentication failed: ${axiosErr.response.status}`)
      } else {
        this.log.error('Authentication failed:', axiosErr.message)
      }
      return false
    }
  }

  private getAuthHeaders(): Record<string, string> {
    return {
      ...VEHICLE_HEADERS,
      'Content-Type': 'application/json',
      accessToken: this.tokens?.accessToken ?? '',
      refreshToken: this.tokens?.refreshToken ?? '',
    }
  }

  private createApiClient(): AxiosInstance {
    return axios.create({
      baseURL: API_ENDPOINTS.vehicle,
      headers: this.getAuthHeaders(),
      httpsAgent: this.httpsAgent,
    })
  }

  private async requestStatus(): Promise<VehicleStatusResponse | null> {
    if (!(await this.authenticate())) {
      return null
    }
    this.usage.statusRequests += 1
    this.usage.lastStatusRequestAt = new Date()
    try {
      const client = this.createApiClient()
      const response = await client.get<VehicleStatusResponse>(
        `/vehicle/getLastStatus?vin=${this.config.vin}&flag=true`,
      )
      const body = response.data
      if (body != null) {
        const serialized = typeof body === 'string' ? body : JSON.stringify(body)
        if (serialized) this.usage.statusResponseBytes += Buffer.byteLength(serialized, 'utf8')
      }
      const items: unknown = response.data?.data?.items
      const validItems = Array.isArray(items)
        ? items.filter(
            (item): item is SensorData =>
              item !== null &&
              typeof item === 'object' &&
              (typeof item.code === 'number' || typeof item.code === 'string') &&
              typeof item.value === 'string',
          )
        : []
      if (!validItems.some((item) => knownSensorCodes.has(String(item.code)))) {
        this.usage.statusFailures += 1
        this.log.warn('No vehicle data in response')
        return null
      }
      this.usage.statusSuccesses += 1
      this.usage.lastStatusSuccessAt = new Date()
      return {
        ...response.data,
        data: { ...response.data.data, items: validItems },
      }
    } catch (err: unknown) {
      this.usage.statusFailures += 1
      const axiosErr = err as { response?: { status?: number }; message?: string }
      if (axiosErr.response) this.log.error(`Failed to get status: ${axiosErr.response.status}`)
      else this.log.error('Failed to get status:', axiosErr.message)
      return null
    } finally {
      this.logUsageSummary()
    }
  }

  async getStatus(): Promise<VehicleStatus | null> {
    const responseData = await this.requestStatus()
    if (!responseData) return this.cachedStatus
    const items = responseData.data.items
    const findValue = (code: number): string | undefined =>
      items.find((item) => String(item.code) === String(code))?.value
    const readControl = (code: number, active: '0' | '1'): boolean | undefined => {
      const value = findValue(code)
      return value === '0' || value === '1' ? value === active : undefined
    }
    const batteryRaw = findValue(SENSOR_CODES.batterySOC)
    const chargingRaw = findValue(SENSOR_CODES.chargingStatus)
    this.cachedStatus = {
      doorLocked: readControl(SENSOR_CODES.doorLock, '0'),
      trunkClosed: readControl(SENSOR_CODES.trunkState, '0'),
      batteryLevel: batteryRaw ? Number(batteryRaw) : 0,
      isCharging: chargingRaw === '1',
      acOn: readControl(SENSOR_CODES.acStatus, '1'),
      windowFrontLeftClosed: findValue(SENSOR_CODES.windowFrontLeft) === '1',
      windowFrontRightClosed: findValue(SENSOR_CODES.windowFrontRight) === '1',
      windowRearLeftClosed: findValue(SENSOR_CODES.windowRearLeft) === '1',
      windowRearRightClosed: findValue(SENSOR_CODES.windowRearRight) === '1',
      sunroofClosed: findValue(SENSOR_CODES.sunroof) === '3',
      latitude: responseData.data.latitude
        ? Number.parseFloat(responseData.data.latitude)
        : undefined,
      longitude: responseData.data.longitude
        ? Number.parseFloat(responseData.data.longitude)
        : undefined,
      lastUpdated: new Date(),
      evRange: Number(findValue(SENSOR_CODES.evRange)) || 0,
      gasRange: Number(findValue(SENSOR_CODES.gasRange)) || 0,
      fuelLevel: Number(findValue(SENSOR_CODES.fuelLevel)) || 0,
      auxiliaryBattery: Number(findValue(SENSOR_CODES.auxiliaryBattery)) || 0,
      odometer: Number(findValue(SENSOR_CODES.odometer)) || 0,
      chargerConnected: String(findValue(SENSOR_CODES.chargerConnected)) === '1',
      tirePressures: {
        frontLeft: Number(findValue(SENSOR_CODES.tirePressureFrontLeft)) || 0,
        frontRight: Number(findValue(SENSOR_CODES.tirePressureFrontRight)) || 0,
        rearLeft: Number(findValue(SENSOR_CODES.tirePressureRearLeft)) || 0,
        rearRight: Number(findValue(SENSOR_CODES.tirePressureRearRight)) || 0,
      },
      tireTemperatures: {
        frontLeft: Number(findValue(SENSOR_CODES.tireTempFrontLeft)) || 0,
        frontRight: Number(findValue(SENSOR_CODES.tireTempFrontRight)) || 0,
        rearLeft: Number(findValue(SENSOR_CODES.tireTempRearLeft)) || 0,
        rearRight: Number(findValue(SENSOR_CODES.tireTempRearRight)) || 0,
      },
    }
    return this.cachedStatus
  }

  getCachedStatus(): VehicleStatus | null {
    return this.cachedStatus
  }

  getApiUsageStats(): ApiUsageStats {
    return structuredClone(this.usage)
  }

  async getRawStatus(): Promise<VehicleStatusResponse['data'] | null> {
    return (await this.requestStatus())?.data ?? null
  }

  private canSendCommand(): boolean {
    if (!this.lastCommand) {
      return true
    }
    return Date.now() - this.lastCommand.timestamp >= COMMAND_TIMEOUT_MS
  }

  async getCommandResult(
    seqNo: string,
  ): Promise<{ remoteType: string; resultCode: string } | null> {
    if (!(await this.authenticate())) {
      return null
    }

    try {
      this.usage.commandResultRequests += 1
      const client = this.createApiClient()
      const response = await client.get(
        `/vehicle/getRemoteCtrlResultT5?seqNo=${seqNo}&vin=${this.config.vin}`,
      )

      if (response.data?.data?.[0]) {
        return {
          remoteType: response.data.data[0].remoteType,
          resultCode: response.data.data[0].resultCode,
        }
      }
      return null
    } catch {
      this.log.error('Failed to get command result')
      return null
    }
  }

  getLastSeqNo(): string | null {
    return this.lastCommand?.seqNo ?? null
  }

  private async sendCommand(
    serviceCode: string,
    instructions: Record<string, unknown>,
  ): Promise<CommandResult> {
    if (!(await this.authenticate())) {
      return { result: false, message: 'Authentication failed' }
    }

    if (!this.canSendCommand()) {
      const waitTime = Math.ceil(
        (COMMAND_TIMEOUT_MS - (Date.now() - (this.lastCommand?.timestamp ?? 0))) / 1000,
      )
      this.log.warn(`Command rate limited, wait ${waitTime}s`)
      return {
        result: false,
        message: `Please wait ${waitTime}s before sending another command`,
      }
    }

    const seqNo = `${crypto.randomUUID().replace(/-/g, '')}1234`

    const payload = {
      instructions: {
        [serviceCode]: instructions,
      },
      remoteType: 0,
      securityPassword: md5(this.config.pin),
      seqNo,
      type: 2,
      vin: this.config.vin,
    }

    try {
      this.usage.commandRequests += 1
      const client = this.createApiClient()
      const response = await client.post('/vehicle/T5/sendCmd', payload)

      this.lastCommand = { seqNo, timestamp: Date.now() }

      if (response.data?.code === '000000') {
        this.usage.commandSuccesses += 1
        this.log.info('Command executed successfully')
        return { result: true, message: 'Command sent' }
      }

      this.log.warn(`Command failed: ${response.data?.description || 'Unknown error'}`)
      this.usage.commandFailures += 1
      return {
        result: false,
        message: response.data?.description ?? 'Unknown error',
        code: response.data?.code,
      }
    } catch (err: unknown) {
      this.usage.commandFailures += 1
      const axiosErr = err as { response?: { status?: number; data?: unknown }; message?: string }
      if (axiosErr.response) {
        this.log.error(`Command failed: ${axiosErr.response.status}`)
      } else {
        this.log.error('Command failed:', axiosErr.message)
      }
      return { result: false, message: 'Command failed' }
    }
  }

  private logUsageSummary(): void {
    if (this.usage.statusRequests === 1 || this.usage.statusRequests % 10 === 0) {
      const age = this.cachedStatus
        ? Math.floor((Date.now() - this.cachedStatus.lastUpdated.getTime()) / 1000)
        : 'unknown'
      this.log.info(
        `GWM API usage: logins=${this.usage.loginRequests}, ` +
          `status_requests=${this.usage.statusRequests}, ` +
          `status_successes=${this.usage.statusSuccesses}, ` +
          `status_failures=${this.usage.statusFailures}, ` +
          `estimated_status_bytes=${this.usage.statusResponseBytes}, ` +
          `commands=${this.usage.commandRequests}, ` +
          `command_successes=${this.usage.commandSuccesses}, ` +
          `command_failures=${this.usage.commandFailures}, ` +
          `command_results=${this.usage.commandResultRequests}, previous_cache_age_s=${age}`,
      )
    }
  }

  async controlDoors(action: DoorAction): Promise<CommandResult> {
    this.log.info(`Door lock: ${action === 'CLOSE' ? 'locking' : 'unlocking'}`)
    return this.sendCommand(SERVICE_CODES.doors, {
      operationTime: '0',
      switchOrder: action === 'CLOSE' ? '2' : '1',
    })
  }

  async controlTrunk(action: TrunkAction): Promise<CommandResult> {
    this.log.info(`Trunk: ${action === 'CLOSE' ? 'closing' : 'opening'}`)
    return this.sendCommand(SERVICE_CODES.trunk, {
      operationTime: '0',
      switchOrder: action === 'CLOSE' ? '2' : '1',
    })
  }

  async controlAC(action: ACAction, temperature = 22, duration = 15): Promise<CommandResult> {
    this.log.info(`A/C: turning ${action} at ${temperature}°C for ${duration} min`)
    return this.sendCommand(SERVICE_CODES.ac, {
      airConditioner: {
        operationTime: duration.toString(),
        switchOrder: action === 'ON' ? '1' : '2',
        temperature: temperature.toString(),
      },
    })
  }
}
