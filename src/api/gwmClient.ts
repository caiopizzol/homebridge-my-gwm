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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function gatewayErrorCode(body: unknown): string | undefined {
  if (!isRecord(body) || body.code === undefined || body.code === '000000') return undefined
  return typeof body.code === 'string' && /^\d{6}$/.test(body.code) ? body.code : 'unknown'
}

function readTokenPair(value: unknown): Pick<AuthTokens, 'accessToken' | 'refreshToken'> | null {
  if (!isRecord(value)) return null
  const { accessToken, refreshToken } = value
  if (typeof accessToken !== 'string' || !accessToken) return null
  if (refreshToken != null && typeof refreshToken !== 'string') return null
  return { accessToken, refreshToken: refreshToken ?? '' }
}

function isSensor(item: unknown): item is SensorData {
  return (
    isRecord(item) &&
    (typeof item.code === 'number' || typeof item.code === 'string') &&
    typeof item.value === 'string'
  )
}

function readStatus(body: unknown): VehicleStatusResponse['data'] | null {
  if (!isRecord(body) || !isRecord(body.data)) return null
  const { items, latitude, longitude, hyEngSts, ...extra } = body.data
  if (!Array.isArray(items)) return null
  const valid = items.filter(isSensor)
  if (!valid.some((item) => knownSensorCodes.has(String(item.code)))) return null
  return {
    ...extra,
    ...(typeof latitude === 'string' && { latitude }),
    ...(typeof longitude === 'string' && { longitude }),
    ...(typeof hyEngSts === 'string' && { hyEngSts }),
    items: valid,
  }
}

const knownSensorCodes = new Set(Object.values(SENSOR_CODES).map(String))
const loginAgent = new https.Agent({ rejectUnauthorized: true })
const REQUEST_TIMEOUT_MS = 15_000
const STATUS_REJECTION_COOLDOWN_MS = 60 * 60 * 1000

export class GWMClient {
  private readonly config: GWMConfig
  private readonly log: Logger
  private readonly storagePath: string
  private tokens: AuthTokens | null = null
  private deviceId: string
  private readonly vehicleAgent: https.Agent
  private commandPending = false
  private lastCommand: LastCommand | null = null
  private cachedStatus: VehicleStatus | null = null
  private statusCooldownUntil = 0
  private loginPending?: Promise<boolean>
  private authenticationBlocked = false
  private signInRefused = false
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
    this.vehicleAgent = this.createVehicleAgent()
    this.loadTokens()
  }

  private getOrCreateDeviceId(): string {
    const deviceIdPath = path.join(this.storagePath, 'gwm-device-id.txt')
    try {
      if (fs.existsSync(deviceIdPath)) {
        return fs.readFileSync(deviceIdPath, 'utf8').trim()
      }
    } catch {}
    const newId = md5(crypto.randomUUID())
    try {
      fs.writeFileSync(deviceIdPath, newId)
    } catch (err) {
      this.log.warn('Could not save device ID:', err)
    }
    return newId
  }

  private createVehicleAgent(): https.Agent {
    const certsDir = path.join(__dirname, '..', '..', 'certs')
    try {
      const cert = fs.readFileSync(path.join(certsDir, 'gwm_general.cer'))
      const key = fs.readFileSync(path.join(certsDir, 'gwm_general.key'))
      return new https.Agent({ cert, key, rejectUnauthorized: true })
    } catch (err) {
      this.log.warn('SSL certificates not found, using default agent:', err)
      return new https.Agent({ rejectUnauthorized: true })
    }
  }

  private getTokensPath(): string {
    return path.join(this.storagePath, 'gwm-tokens.json')
  }

  private loadTokens(): void {
    try {
      const data = fs.readFileSync(this.getTokensPath(), 'utf8')
      const value: unknown = JSON.parse(data)
      const pair = readTokenPair(value)
      const expiresAt = isRecord(value) ? value.expiresAt : undefined
      this.tokens =
        pair && typeof expiresAt === 'number' && Number.isFinite(expiresAt)
          ? { ...pair, expiresAt }
          : null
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
    const fallback = Date.now() + 3_600_000
    const payload = token.split('.')[1]
    if (!payload) return fallback
    try {
      const decoded: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString())
      if (!isRecord(decoded) || typeof decoded.exp !== 'number') return fallback
      const expiresAt = decoded.exp * 1000
      return Number.isFinite(expiresAt) ? expiresAt : fallback
    } catch {
      return fallback
    }
  }

  async authenticate(): Promise<boolean> {
    if (this.authenticationBlocked) return false

    if (this.tokens && !this.isTokenExpired()) {
      return true
    }

    this.loginPending ??= this.performAuthentication().finally(() => {
      this.loginPending = undefined
    })
    return this.loginPending
  }

  wasSignInRefused(): boolean {
    return this.signInRefused
  }

  private async performAuthentication(): Promise<boolean> {
    this.log.info('Authenticating with GWM...')
    this.signInRefused = false
    this.usage.loginRequests += 1

    try {
      const response = await axios.post<unknown>(
        API_ENDPOINTS.login,
        {
          account: this.config.username,
          password: md5(this.config.password),
          deviceId: this.deviceId,
        },
        {
          headers: {
            ...LOGIN_HEADERS,
            request_no: `N${Date.now()}`,
            'Content-Type': 'application/json',
          },
          httpsAgent: loginAgent,
          maxRedirects: 0,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      )

      const body = response.data
      const code = gatewayErrorCode(body)
      if (code) {
        this.signInRefused = true
        if (code === '308103') {
          this.authenticationBlocked = true
          this.log.error(
            'GWM requires verification in My GWM. Complete it there and restart Homebridge.',
          )
        }
        this.log.error('Authentication failed: GWM code ' + code)
        return false
      }
      const pair = isRecord(body) ? readTokenPair(body.data) : null
      if (pair) {
        this.tokens = { ...pair, expiresAt: this.parseJwtExpiration(pair.accessToken) }
        this.saveTokens()
        this.log.info('Authentication successful')
        return true
      }

      this.log.error('Authentication failed: No token in response')
      return false
    } catch (err: unknown) {
      const status = isRecord(err) && isRecord(err.response) ? err.response.status : undefined
      this.signInRefused = typeof status === 'number' && status >= 400 && status < 500
      if (status === 418) {
        this.authenticationBlocked = true
        this.log.error(
          'GWM rejected login with HTTP 418. Verify access in My GWM and restart Homebridge.',
        )
        return false
      }
      this.logRequestError('Authentication failed', err)
      return false
    }
  }

  private logRequestError(message: string, error: unknown): void {
    if (isRecord(error) && error.code === 'ERR_SSL_CA_MD_TOO_WEAK') {
      this.log.error(
        message +
          ': Node.js rejected the certificate chain. Update Homebridge to Node.js 22.24.0 or 24.24.0 and restart.',
      )
    } else if (
      isRecord(error) &&
      isRecord(error.response) &&
      typeof error.response.status === 'number'
    ) {
      this.log.error(message + ': ' + error.response.status)
    } else {
      this.log.error(message + ':', error instanceof Error ? error.message : 'Unknown error')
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
      httpsAgent: this.vehicleAgent,
      maxRedirects: 0,
    })
  }

  private async requestStatus(): Promise<VehicleStatusResponse | null> {
    if (Date.now() < this.statusCooldownUntil) return null
    if (!(await this.authenticate()) || Date.now() < this.statusCooldownUntil) {
      return null
    }
    this.usage.statusRequests += 1
    this.usage.lastStatusRequestAt = new Date()
    try {
      const client = this.createApiClient()
      const response = await client.get<unknown>(
        `/vehicle/getLastStatus?vin=${this.config.vin}&flag=true`,
        { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
      )
      const body = response.data
      if (body != null) {
        const serialized = typeof body === 'string' ? body : JSON.stringify(body)
        if (serialized) this.usage.statusResponseBytes += Buffer.byteLength(serialized, 'utf8')
      }
      const code = gatewayErrorCode(body)
      if (code) {
        this.usage.statusFailures += 1
        if (code === '607012') {
          this.statusCooldownUntil = Date.now() + STATUS_REJECTION_COOLDOWN_MS
          this.log.warn(
            'Vehicle status rejected: GWM code 607012. Pausing status checks for one hour.',
          )
        } else {
          this.log.warn('Vehicle status rejected: GWM code ' + code)
        }
        return null
      }
      const data = readStatus(body)
      if (!data) {
        this.usage.statusFailures += 1
        this.log.warn('No vehicle data in response')
        return null
      }
      this.usage.statusSuccesses += 1
      this.usage.lastStatusSuccessAt = new Date()
      return { data }
    } catch (err: unknown) {
      this.usage.statusFailures += 1
      this.logRequestError('Failed to get status', err)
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
    const readNumber = (code: number): number | undefined => {
      const value = findValue(code)
      const number = value?.trim() ? Number(value) : Number.NaN
      return Number.isFinite(number) ? number : undefined
    }
    const readFlag = (code: number, active: number): boolean | undefined => {
      const value = readNumber(code)
      return value === undefined ? undefined : value === active
    }
    this.cachedStatus = {
      doorLocked: readControl(SENSOR_CODES.doorLock, '0'),
      trunkClosed: readControl(SENSOR_CODES.trunkState, '0'),
      batteryLevel: readNumber(SENSOR_CODES.batterySOC),
      isCharging: readFlag(SENSOR_CODES.chargingStatus, 1),
      acOn: readControl(SENSOR_CODES.acStatus, '1'),
      windowFrontLeftClosed: readFlag(SENSOR_CODES.windowFrontLeft, 1),
      windowFrontRightClosed: readFlag(SENSOR_CODES.windowFrontRight, 1),
      windowRearLeftClosed: readFlag(SENSOR_CODES.windowRearLeft, 1),
      windowRearRightClosed: readFlag(SENSOR_CODES.windowRearRight, 1),
      sunroofClosed: readFlag(SENSOR_CODES.sunroof, 3),
      latitude: responseData.data.latitude
        ? Number.parseFloat(responseData.data.latitude)
        : undefined,
      longitude: responseData.data.longitude
        ? Number.parseFloat(responseData.data.longitude)
        : undefined,
      lastUpdated: new Date(),
      evRange: readNumber(SENSOR_CODES.evRange),
      gasRange: readNumber(SENSOR_CODES.gasRange),
      fuelLevel: readNumber(SENSOR_CODES.fuelLevel),
      auxiliaryBattery: readNumber(SENSOR_CODES.auxiliaryBattery),
      odometer: readNumber(SENSOR_CODES.odometer),
      chargerConnected: readFlag(SENSOR_CODES.chargerConnected, 1),
      tirePressures: {
        frontLeft: readNumber(SENSOR_CODES.tirePressureFrontLeft),
        frontRight: readNumber(SENSOR_CODES.tirePressureFrontRight),
        rearLeft: readNumber(SENSOR_CODES.tirePressureRearLeft),
        rearRight: readNumber(SENSOR_CODES.tirePressureRearRight),
      },
      tireTemperatures: {
        frontLeft: readNumber(SENSOR_CODES.tireTempFrontLeft),
        frontRight: readNumber(SENSOR_CODES.tireTempFrontRight),
        rearLeft: readNumber(SENSOR_CODES.tireTempRearLeft),
        rearRight: readNumber(SENSOR_CODES.tireTempRearRight),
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

  async getCommandResult(
    seqNo: string,
  ): Promise<{ remoteType: string; resultCode: string } | null> {
    if (!(await this.authenticate())) {
      return null
    }

    try {
      this.usage.commandResultRequests += 1
      const client = this.createApiClient()
      const response = await client.get<unknown>(
        `/vehicle/getRemoteCtrlResultT5?seqNo=${seqNo}&vin=${this.config.vin}`,
        { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
      )

      const results = isRecord(response.data) ? response.data.data : undefined
      const result: unknown = Array.isArray(results) ? results[0] : undefined
      if (
        isRecord(result) &&
        typeof result.remoteType === 'string' &&
        typeof result.resultCode === 'string'
      ) {
        return { remoteType: result.remoteType, resultCode: result.resultCode }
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
    if (this.commandPending) {
      return { result: false, message: 'A vehicle command is already in progress' }
    }

    const remaining = this.lastCommand
      ? this.lastCommand.timestamp + COMMAND_TIMEOUT_MS - Date.now()
      : 0
    if (remaining > 0) {
      const waitTime = Math.ceil(remaining / 1000)
      this.log.warn(`Command rate limited, wait ${waitTime}s`)
      return {
        result: false,
        message: `Please wait ${waitTime}s before sending another command`,
      }
    }

    this.commandPending = true
    let attempt: { seqNo: string; signal: AbortSignal } | undefined
    try {
      if (!(await this.authenticate())) {
        return { result: false, message: 'Authentication failed' }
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

      this.usage.commandRequests += 1
      const client = this.createApiClient()
      attempt = { seqNo, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
      const response = await client.post<unknown>('/vehicle/T5/sendCmd', payload, {
        signal: attempt.signal,
      })

      this.lastCommand = { seqNo, timestamp: Date.now() }

      const data = isRecord(response.data) ? response.data : {}
      const code = typeof data.code === 'string' ? data.code : undefined
      if (code === '000000') {
        this.statusCooldownUntil = 0
        this.usage.commandSuccesses += 1
        this.log.info('Command executed successfully')
        return { result: true, message: 'Command sent' }
      }

      const message = typeof data.description === 'string' ? data.description : 'Unknown error'
      this.log.warn('Command failed: ' + (message || 'Unknown error'))
      this.usage.commandFailures += 1
      return { result: false, message, code }
    } catch (err: unknown) {
      this.usage.commandFailures += 1
      if (attempt?.signal.aborted) {
        this.lastCommand = { seqNo: attempt.seqNo, timestamp: Date.now() }
      }
      this.logRequestError('Command failed', err)
      return { result: false, message: 'Command failed' }
    } finally {
      this.commandPending = false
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
