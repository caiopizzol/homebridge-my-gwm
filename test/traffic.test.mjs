import { test, vi, afterEach } from 'vite-plus/test'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const axios = require('axios')
const { GWMPlatform } = require('../dist/platform.js')
const { SENSOR_CODES } = require('../dist/api/constants.js')
const { GWMClient } = require('../dist/api/gwmClient.js')

function setup(t, responses) {
  const dir = mkdtempSync(join(tmpdir(), 'gwm-test-'))
  const original = axios.defaults.adapter
  t.onTestFinished(() => {
    axios.defaults.adapter = original
    rmSync(dir, { recursive: true, force: true })
  })
  const calls = []
  const lines = []
  const record = (...args) => lines.push(args.join(' '))
  const log = { debug: record, info: record, warn: record, error: record }
  const config = {
    username: 'test-user',
    password: 'test-password',
    vin: 'test-vin',
    pin: 'test-pin',
  }
  const api = { on() {}, hap: {}, user: { storagePath: () => dir } }
  axios.defaults.adapter = async (config) => {
    calls.push(config.url)
    const data = responses.shift()
    if (data instanceof Error) throw data
    return { data, status: 200, headers: {}, config }
  }
  return { dir, calls, lines, log, config, api }
}

const login = { data: { accessToken: 'test-token', refreshToken: 'test-refresh' } }
const good = {
  data: {
    latitude: '12.345678',
    items: [
      { code: String(SENSOR_CODES.batterySOC), value: '62' },
      { code: SENSOR_CODES.tireTempFrontRight, value: '31' },
      { code: SENSOR_CODES.tireTempRearRight, value: '29' },
    ],
  },
  message: 'veículo',
}

test('one login and one shared status request serve cached reads, raw requests count separately', async (t) => {
  const { dir, calls, lines, log, config, api } = setup(t, [login, good, good])
  const platform = new GWMPlatform(log, config, api)
  const client = new GWMClient(config, log, dir)
  platform.client = client
  const status = await client.getStatus()
  assert.equal(status.batteryLevel, 62)
  assert.equal(status.tireTemperatures.frontRight, 31)
  assert.equal(status.tireTemperatures.rearRight, 29)
  for (let i = 0; i < 23; i++) assert.equal(platform.getVehicleStatus(), status)
  assert.equal(calls.length, 2)
  assert.deepEqual(await client.getRawStatus(), good.data)
  const usage = client.getApiUsageStats()
  assert.equal(usage.statusRequests, 2)
  assert.equal(usage.loginRequests, 1)
  assert.equal(usage.statusSuccesses, 2)
  assert.equal(usage.statusResponseBytes, 2 * Buffer.byteLength(JSON.stringify(good)))
  assert.equal(lines.filter((line) => line.includes('GWM API usage')).length, 1)
  assert.doesNotMatch(lines.join(' '), /test-|12\.345678|veículo/)
})

test('malformed and failed requests retain the last sample and log failures at request ten', async (t) => {
  const bad = [
    {},
    [],
    [null],
    [{ code: null, value: null }],
    [{ code: 1, value: {} }],
    [{ code: {}, value: '1' }],
    null,
    false,
  ].map((items) => ({ data: { items } }))
  const { dir, lines, log, config } = setup(t, [login, good, ...bad, new Error('offline')])
  const client = new GWMClient(config, log, dir)
  const sample = await client.getStatus()
  const initial = client.getApiUsageStats()
  for (let i = 0; i < 9; i++) assert.equal(await client.getStatus(), sample)
  const usage = client.getApiUsageStats()
  assert.equal(usage.statusFailures, 9)
  assert.equal(usage.statusSuccesses, 1)
  assert.deepEqual(usage.lastStatusSuccessAt, initial.lastStatusSuccessAt)
  assert.match(lines.join(' '), /status_requests=10, status_successes=1, status_failures=9/)
})

test('valid sensors survive malformed entries in the same response', async (t) => {
  const partial = {
    data: {
      items: [
        { code: SENSOR_CODES.batterySOC, value: null },
        { code: String(SENSOR_CODES.batterySOC), value: '71' },
        { code: SENSOR_CODES.tireTempFrontLeft, value: null },
        null,
      ],
    },
  }
  const unusable = { data: { items: [null, { code: 999, value: '1' }] } }
  const { dir, log, config } = setup(t, [login, good, partial, partial, unusable])
  const client = new GWMClient(config, log, dir)
  await client.getStatus()
  const status = await client.getStatus()
  assert.equal(status.batteryLevel, 71)
  assert.deepEqual((await client.getRawStatus()).items, [partial.data.items[1]])
  assert.equal(await client.getStatus(), status)
  assert.equal(client.getApiUsageStats().statusSuccesses, 3)
  assert.equal(client.getApiUsageStats().statusFailures, 1)
})

test('failed authentication leaves polling stopped and counts no status requests', async (t) => {
  const { log, config, api, lines, calls } = setup(t, [
    Object.assign(new Error(), { response: { status: 418 } }),
  ])
  const platform = new GWMPlatform(log, config, api)
  await platform.discoverDevices()
  assert.equal(calls.length, 1)
  assert.equal(platform.client.getApiUsageStats().statusRequests, 0)
  assert.match(lines.join(' '), /418.*polling has not started/)
})

test('a command rejected by the local cooldown produces no cloud request', async (t) => {
  const { dir, calls, log, config } = setup(t, [login, { code: '000000' }, { data: [] }])
  const client = new GWMClient(config, log, dir)
  assert.equal((await client.controlDoors('CLOSE')).result, true)
  assert.equal((await client.controlDoors('OPEN')).result, false)
  await client.getCommandResult(client.getLastSeqNo())
  const usage = client.getApiUsageStats()
  assert.equal(usage.commandRequests, 1)
  assert.equal(usage.commandSuccesses, 1)
  assert.equal(usage.commandResultRequests, 1)
  assert.equal(calls.length, 3)
})

test('the configured interval stays inside the supported Node timer range', (t) => {
  const { log, config, api, lines } = setup(t, [])
  const timer = vi.spyOn(global, 'setInterval').mockImplementation(() => {})
  for (const [refreshInterval, expected] of [
    [undefined, 900],
    [NaN, 900],
    [30, 300],
    [1200, 1200],
    [2592000, 2147483],
  ]) {
    const platform = new GWMPlatform(log, { ...config, refreshInterval }, api)
    platform.startStatusPolling()
    assert.equal(timer.mock.calls.at(-1)[1], expected * 1000)
    assert.ok(lines.at(-1).includes('every ' + expected + 's'))
  }
})

test('legacy intervals remain valid in Homebridge and warn when clamped', (t) => {
  const schema = require('../config.schema.json').schema.properties.refreshInterval
  assert.equal(schema.minimum, 30)
  assert.equal(schema.default, 900)
  const { log, config, api } = setup(t, [])
  const warnings = vi.spyOn(log, 'warn')
  for (const refreshInterval of [30, 299, 300, 900]) {
    const platform = new GWMPlatform(log, { ...config, refreshInterval }, api)
    assert.equal(platform.getRefreshInterval(), Math.max(300, refreshInterval))
  }
  assert.equal(warnings.mock.calls.length, 2)
  assert.match(warnings.mock.calls[0][0], /30s.*Using 300s/)
  assert.match(warnings.mock.calls[1][0], /299s.*Using 300s/)
})

async function startControl(t, name, service, target, current, before, after) {
  const { dir, calls, log, config } = setup(t, [login, before, { code: '000000' }, after])
  const { HomebridgeAPI } = require('homebridge/lib/api')
  const api = new HomebridgeAPI()
  vi.spyOn(api.user, 'storagePath').mockReturnValue(dir)
  api.registerPlatformAccessories = () => {}
  const platform = new GWMPlatform(log, config, api)
  vi.spyOn(global, 'setInterval').mockImplementation(() => {})
  await platform.discoverDevices()
  const accessory = [...platform.accessories.values()].find((a) => a.displayName === 'GWM ' + name)
  const control = accessory.getService(api.hap.Service[service])
  const setter = control.getCharacteristic(api.hap.Characteristic[target])
  const state = control.getCharacteristic(api.hap.Characteristic[current])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const timer = vi.spyOn(global, 'setTimeout')
  assert.equal(await state.handleGetRequest(), 0)
  await setter.handleSetRequest(1)
  assert.equal(state.value, 0)
  assert.equal(setter.value, 1)
  assert.equal(calls.length, 3)
  assert.equal(timer.mock.calls.length, 1)
  await vi.advanceTimersByTimeAsync(59999)
  assert.equal(calls.length, 3)
  await vi.advanceTimersByTimeAsync(1)
  assert.equal(calls.length, 4)
  assert.equal(platform.client.getApiUsageStats().statusRequests, 2)
  return { setter, state, calls, timer }
}

for (const [name, service, target, current, code, value] of [
  ['Door Lock', 'LockMechanism', 'LockTargetState', 'LockCurrentState', SENSOR_CODES.doorLock, '0'],
  ['Trunk', 'LockMechanism', 'LockTargetState', 'LockCurrentState', SENSOR_CODES.trunkState, '0'],
  [
    'Air Conditioner',
    'HeaterCooler',
    'Active',
    'CurrentHeaterCoolerState',
    SENSOR_CODES.acStatus,
    '1',
  ],
]) {
  const sample = (value) => ({ data: { items: [{ code, value }] } })
  const before = sample(value === '0' ? '1' : '0')
  for (const changed of [true, false]) {
    const outcome = changed ? 'changed' : 'unchanged'
    test(name + ' pushes the ' + outcome + ' reported state before a HomeKit read', async (t) => {
      const after = changed ? sample(value) : before
      const { setter, state, calls, timer } = await startControl(
        t,
        name,
        service,
        target,
        current,
        before,
        after,
      )
      const expected = changed ? (service === 'HeaterCooler' ? 3 : 1) : 0
      assert.equal(state.value, expected)
      assert.equal(setter.value, Number(changed))
      assert.equal(await state.handleGetRequest(), expected)
      assert.equal(await setter.handleGetRequest(), Number(changed))
      await assert.rejects(setter.handleSetRequest(0))
      assert.equal(timer.mock.calls.length, 1)
      assert.equal(calls.length, 4)
    })
  }
}

for (const [outcome, response] of Object.entries({ failed: new Error('offline'), partial: good })) {
  test('a ' + outcome + ' follow-up leaves the door target pending', async (t) => {
    const before = { data: { items: [{ code: SENSOR_CODES.doorLock, value: '1' }] } }
    const { setter, state, calls } = await startControl(
      t,
      'Door Lock',
      'LockMechanism',
      'LockTargetState',
      'LockCurrentState',
      before,
      response,
    )
    assert.equal(setter.value, 1)
    assert.equal(state.value, 0)
    if (outcome === 'partial') await assert.rejects(state.handleGetRequest())
    assert.equal(calls.length, 4)
  })
}
