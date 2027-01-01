import { expect, test, vi, afterEach } from 'vite-plus/test'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})
const assert = require('node:assert/strict')
const { X509Certificate } = require('node:crypto')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const axios = require('axios')
const { satisfies } = require('semver')
const { GWMPlatform } = require('../dist/platform.js')
const { SENSOR_CODES } = require('../dist/api/constants.js')
const { GWMClient } = require('../dist/api/gwmClient.js')
const homebridge = dirname(require.resolve(process.env.HOMEBRIDGE_PACKAGE))
const { Plugin } = require(join(homebridge, 'plugin.js'))
const { HomebridgeAPI } = require(join(homebridge, 'api.js'))

test('Homebridge loads the package and registers the platform named in the schema', async () => {
  const pkg = require('../package.json')
  const schema = require('../config.schema.json')
  const plugin = new Plugin(pkg.name, join(import.meta.dirname, '..'), pkg)
  const registerPlatform = vi.fn()
  await plugin.load()
  await plugin.initialize({ registerPlatform })
  expect(registerPlatform).toHaveBeenCalledExactlyOnceWith(
    pkg.name,
    schema.pluginAlias,
    GWMPlatform,
  )
  assert.equal(schema.pluginType, 'platform')
  assert.ok(pkg.keywords.includes('homebridge-plugin'))
  for (const range of [pkg.peerDependencies.homebridge, pkg.engines.homebridge])
    assert.ok(satisfies(new HomebridgeAPI().serverVersion, range))
})

function setup(t, responses) {
  const dir = mkdtempSync(join(tmpdir(), 'gwm-test-'))
  const original = axios.defaults.adapter
  t.onTestFinished(() => {
    axios.defaults.adapter = original
    rmSync(dir, { recursive: true, force: true })
  })
  const calls = []
  const requests = []
  const expectedRequests = responses.length
  t.onTestFinished(() => assert.ok(calls.length <= expectedRequests, 'Unexpected HTTP request'))
  const lines = []
  const record = (...args) => lines.push(args.join(' '))
  const log = { debug: record, info: record, warn: record, error: record }
  const config = {
    username: 'test-user',
    password: 'test-password',
    vin: 'test-vin',
    pin: 'test-pin',
  }
  const api = new HomebridgeAPI()
  vi.spyOn(api.user, 'storagePath').mockReturnValue(dir)
  api.registerPlatformAccessories = () => {}
  axios.defaults.adapter = async (config) => {
    calls.push(config.url)
    requests.push(config)
    const data = await responses.shift()
    if (data instanceof Error) throw data
    return { data, status: 200, headers: {}, config }
  }
  return { dir, calls, lines, log, config, api, requests }
}

const login = { data: { accessToken: 'test-token', refreshToken: 'test-refresh' } }
const good = {
  data: {
    latitude: '12.345678',
    items: [
      { code: '2013021', value: '62' },
      { code: 2101006, value: '31' },
      { code: 2101008, value: '29' },
    ],
  },
  message: 'veículo',
}

test('web login uses the saved device ID and isolates the vehicle certificate and tokens', async (t) => {
  const { dir, log, config, requests } = setup(t, [{ ...login, code: '000000' }, good])
  writeFileSync(join(dir, 'gwm-device-id.txt'), 'known-device')
  writeFileSync(
    join(dir, 'gwm-tokens.json'),
    JSON.stringify({ accessToken: 'expired', refreshToken: 'old-refresh', expiresAt: 1 }),
  )
  const client = new GWMClient(config, log, dir)
  assert.equal((await client.getStatus()).batteryLevel, 62)
  const [web, vehicle] = requests
  assert.equal(web.method, 'post')
  assert.equal(
    web.url,
    'https://loja.gwmmotors.com.br/brazil-official-commerce/brazil-official-gateway/pc-api/api/v1.0/userAuth/loginAccount',
  )
  assert.deepEqual(JSON.parse(web.data), {
    account: config.username,
    password: require('md5')(config.password),
    deviceId: 'known-device',
  })
  assert.equal(web.headers.has('accessToken'), false)
  assert.equal(web.headers.has('refreshToken'), false)
  assert.match(web.headers.get('request_no'), /^N\d+$/)
  assert.equal(web.headers.get('If-Modified-Since'), '0')
  assert.equal(web.httpsAgent.options.cert, undefined)
  assert.equal(web.httpsAgent.options.key, undefined)
  assert.ok(web.signal instanceof AbortSignal)
  const options = vehicle.httpsAgent.options
  const chain = options.cert
    .toString()
    .match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)
  assert.equal(chain.length, 2)
  const [leaf, issuer] = chain.map((pem) => new X509Certificate(pem))
  assert.ok(leaf.checkIssued(issuer))
  assert.ok(leaf.verify(issuer.publicKey))
  assert.ok(issuer.ca)
  assert.notEqual(issuer.subject, issuer.issuer)
  assert.ok(options.key)
  assert.equal(options.ca, undefined)
  assert.equal(options.ciphers, undefined)
  assert.equal(options.secureOptions, undefined)
  assert.equal(vehicle.headers.get('accessToken'), login.data.accessToken)
  assert.equal(vehicle.headers.get('refreshToken'), login.data.refreshToken)
  for (const request of requests) {
    assert.equal(request.httpsAgent.options.rejectUnauthorized, true)
    assert.equal(request.maxRedirects, 0)
  }
})

test('status distinguishes TLS setup errors from rejected reports and keeps the cache', async (t) => {
  const tlsError = Object.assign(new Error('private TLS detail'), {
    code: 'ERR_SSL_CA_MD_TOO_WEAK',
  })
  const { dir, log, config, lines, calls } = setup(t, [
    login,
    { ...good, code: '000000' },
    tlsError,
    { ...good, code: '607099', description: 'private gateway detail' },
    { code: '607012\nprivate detail' },
  ])
  const client = new GWMClient(config, log, dir)
  const cached = await client.getStatus()
  assert.equal(cached.batteryLevel, 62)
  assert.equal(await client.getStatus(), cached)
  assert.match(lines.at(-1), /certificate chain.*Node\.js 22\.24/)
  assert.equal(await client.getStatus(), cached)
  assert.match(lines.at(-1), /Vehicle status rejected.*607099/)
  assert.equal(await client.getRawStatus(), null)
  assert.match(lines.at(-1), /GWM code unknown/)
  assert.doesNotMatch(lines.join(' '), /private|test-/)
  assert.equal(client.getApiUsageStats().statusFailures, 3)
  assert.equal(client.getApiUsageStats().statusSuccesses, 1)
  assert.equal(calls.length, 5)
})

test('607012 cooldown skips polling and reauthentication, then permits a normal poll', async (t) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const { dir, log, config, calls, requests, lines } = setup(t, [
    login,
    good,
    { code: '607012', description: 'private detail' },
    login,
    good,
  ])
  const client = new GWMClient(config, log, dir)
  const cached = await client.getStatus()
  assert.equal(cached.batteryLevel, 62)
  const session = readFileSync(join(dir, 'gwm-tokens.json'), 'utf8')
  assert.equal(await client.getStatus(), cached)
  assert.match(lines.at(-1), /607012.*one hour/)
  assert.equal(calls.length, 3)
  const usage = client.getApiUsageStats()
  assert.equal(usage.loginRequests, 1)
  assert.equal(usage.statusFailures, 1)

  vi.setSystemTime(Date.now() + 60 * 60 * 1000 - 1)
  assert.equal(await client.getStatus(), cached)
  assert.equal(await client.getRawStatus(), null)
  assert.equal(calls.length, 3)
  assert.deepEqual(client.getApiUsageStats(), usage)
  assert.equal(readFileSync(join(dir, 'gwm-tokens.json'), 'utf8'), session)

  vi.setSystemTime(Date.now() + 1)
  assert.equal((await client.getRawStatus()).items[0].value, '62')
  assert.equal(calls.length, 5)
  assert.equal(client.getApiUsageStats().loginRequests, 2)
  assert.equal(client.getApiUsageStats().statusRequests, 3)
  assert.doesNotMatch(lines.join(' '), /private detail|test-/)
  assert.equal(requests[3].method, 'post')
})

test('a poll waiting for login respects a status pause that starts during login', async (t) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const report = Promise.withResolvers()
  const renewal = Promise.withResolvers()
  const { dir, log, config, calls } = setup(t, [report.promise, renewal.promise, good])
  writeFileSync(
    join(dir, 'gwm-tokens.json'),
    JSON.stringify({
      accessToken: 'test-token',
      refreshToken: 'test-refresh',
      expiresAt: Date.now() + 120_000,
    }),
  )
  const client = new GWMClient(config, log, dir)
  const first = client.getStatus()
  await new Promise(setImmediate)
  vi.setSystemTime(Date.now() + 61_000)
  const second = client.getStatus()
  await new Promise(setImmediate)
  report.resolve({ code: '607012' })
  assert.equal(await first, null)
  renewal.resolve(login)
  assert.equal(await second, null)
  assert.equal(calls.length, 2)
  assert.equal(client.getApiUsageStats().statusRequests, 1)
})

test('only an accepted command ends the status pause early for a follow-up read', async (t) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const { dir, log, config, calls } = setup(t, [
    login,
    { code: '607012' },
    { code: '607012' },
    { code: '000000' },
    good,
  ])
  const client = new GWMClient(config, log, dir)
  assert.equal(await client.getStatus(), null)
  assert.equal((await client.controlDoors('CLOSE')).result, false)
  assert.equal(await client.getStatus(), null)
  assert.equal(calls.length, 3)
  vi.setSystemTime(Date.now() + 60_000)
  assert.equal((await client.controlDoors('CLOSE')).result, true)
  vi.setSystemTime(Date.now() + 60_000)
  assert.equal((await client.getStatus()).batteryLevel, 62)
  assert.equal(calls.length, 5)
})

test('a scheduled refresh and HomeKit lock share one sign-in after expiry', async (t) => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'setTimeout', 'clearTimeout'] })
  const pending = Promise.withResolvers()
  const { log, config, api, calls, requests } = setup(t, [
    login,
    good,
    pending.promise,
    good,
    { code: '000000' },
  ])
  const platform = new GWMPlatform(log, { ...config, refreshInterval: 3600 }, api)
  await platform.discoverDevices()
  const door = platform.accessories.get(api.hap.uuid.generate(config.vin + '-door-lock'))
  const target = door
    .getService(api.hap.Service.LockMechanism)
    .getCharacteristic(api.hap.Characteristic.LockTargetState)

  await vi.advanceTimersByTimeAsync(3_600_000)
  const lock = target.handleSetRequest(1)
  pending.resolve({ data: { accessToken: 'renewed' } })
  await lock
  await vi.advanceTimersByTimeAsync(0)
  assert.deepEqual(calls, [calls[0], calls[1], calls[0], calls[1], '/vehicle/T5/sendCmd'])
  assert.equal(platform.client.getApiUsageStats().loginRequests, 2)
  for (const request of requests.slice(3))
    assert.equal(request.headers.get('accessToken'), 'renewed')
})

for (const { reason, refusal } of [
  {
    reason: '308103',
    refusal: { code: '308103', description: 'private challenge', data: login.data },
  },
  {
    reason: 'HTTP 418',
    refusal: Object.assign(new Error('private response'), { response: { status: 418 } }),
  },
]) {
  test(reason + ' pauses sign-in after expiry until Homebridge restarts', async (t) => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const { dir, log, config, api, calls, lines } = setup(t, [login, good, refusal, login, good])
    const platform = new GWMPlatform(log, { ...config, refreshInterval: 3600 }, api)
    await platform.discoverDevices()
    const session = readFileSync(join(dir, 'gwm-tokens.json'), 'utf8')
    const battery = platform.accessories
      .get(api.hap.uuid.generate(config.vin + '-battery'))
      .getService(api.hap.Service.HumiditySensor)
      .getCharacteristic(api.hap.Characteristic.CurrentRelativeHumidity)
    const door = platform.accessories
      .get(api.hap.uuid.generate(config.vin + '-door-lock'))
      .getService(api.hap.Service.LockMechanism)
      .getCharacteristic(api.hap.Characteristic.LockTargetState)

    await vi.advanceTimersByTimeAsync(3 * 3_600_000)
    assert.equal(calls.length, 3)
    assert.equal(await battery.handleGetRequest(), 62)
    await assert.rejects(door.handleSetRequest(1))
    assert.equal(calls.length, 3)
    assert.equal(readFileSync(join(dir, 'gwm-tokens.json'), 'utf8'), session)
    assert.equal(lines.filter((line) => line.includes(reason)).length, 1)
    assert.match(lines.join(' '), /My GWM.*restart Homebridge/)
    assert.doesNotMatch(lines.join(' '), /private|test-password|test-token|test-refresh/)

    const restarted = new GWMPlatform(log, config, api)
    await restarted.discoverDevices()
    assert.equal(restarted.getVehicleStatus().batteryLevel, 62)
    assert.equal(calls.length, 5)
  })
}

test('a rejected login preserves the expired session and stops before a vehicle read', async (t) => {
  const { dir, log, config, calls, lines } = setup(t, [
    { code: '308103', description: 'private response', data: login.data },
  ])
  const file = join(dir, 'gwm-tokens.json')
  const expired = JSON.stringify({ accessToken: 'old', refreshToken: 'saved', expiresAt: 1 })
  writeFileSync(file, expired)
  const client = new GWMClient(config, log, dir)
  assert.equal(await client.getStatus(), null)
  assert.equal(calls.length, 1)
  assert.equal(readFileSync(file, 'utf8'), expired)
  assert.match(lines.join(' '), /308103/)
  assert.doesNotMatch(lines.join(' '), /test-|private response|saved/)
})

test('a malformed login code is rejected without logging its contents', async (t) => {
  const { dir, log, config, calls, lines } = setup(t, [
    { code: '308103\nprivate response', data: login.data },
  ])
  const client = new GWMClient(config, log, dir)
  assert.equal(await client.authenticate(), false)
  assert.equal(calls.length, 1)
  assert.match(lines.join(' '), /GWM code unknown/)
  assert.doesNotMatch(lines.join(' '), /308103|private response|test-/)
})

function trafficReport(input, client, calls, lines, status, raw) {
  const { lastUpdated, ...readings } = status
  const { lastStatusRequestAt, lastStatusSuccessAt, ...usage } = client.getApiUsageStats()
  return (
    JSON.stringify(
      {
        input,
        calls,
        lines,
        readings,
        raw,
        usage,
        requestAgeMs: Date.now() - lastStatusRequestAt,
        successAgeMs: Date.now() - lastStatusSuccessAt,
        sampleAgeMs: Date.now() - lastUpdated,
      },
      null,
      2,
    ) + '\n'
  )
}

test('one login and one shared status request serve cached reads, raw requests count separately', async (t) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const input = [login, good, good]
  const { dir, calls, lines, log, config, api } = setup(t, [...input])
  const platform = new GWMPlatform(log, config, api)
  const client = new GWMClient(config, log, dir)
  platform.client = client
  const status = await client.getStatus()
  for (let i = 0; i < 23; i++) assert.equal(platform.getVehicleStatus(), status)
  assert.equal(calls.length, 2)
  const raw = await client.getRawStatus()
  assert.doesNotMatch(lines.join(' '), /test-|12\.345678|veículo/)
  await expect(trafficReport(input, client, calls, lines, status, raw)).toMatchFileSnapshot(
    './recordings/cached-reads.txt',
  )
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
  vi.useFakeTimers({ toFake: ['Date'] })
  const input = [login, good, ...bad, { error: 'offline' }]
  const { dir, calls, lines, log, config } = setup(t, [
    ...input.slice(0, -1),
    new Error(input.at(-1).error),
  ])
  const client = new GWMClient(config, log, dir)
  const sample = await client.getStatus()
  const initial = client.getApiUsageStats()
  vi.setSystemTime(Date.now() + 5000)
  for (let i = 0; i < 9; i++) assert.equal(await client.getStatus(), sample)
  const usage = client.getApiUsageStats()
  assert.equal(usage.statusFailures, 9)
  assert.equal(usage.statusSuccesses, 1)
  assert.deepEqual(usage.lastStatusSuccessAt, initial.lastStatusSuccessAt)
  await expect(trafficReport(input, client, calls, lines, sample)).toMatchFileSnapshot(
    './recordings/failed-refreshes.txt',
  )
})

test('valid sensors survive malformed entries in the same response', async (t) => {
  const partial = {
    data: {
      items: [
        { code: SENSOR_CODES.batterySOC, value: null },
        { code: '2013021', value: '71' },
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

test('a pending vehicle command blocks other controls until 60 seconds after its response', async (t) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const pending = Promise.withResolvers()
  const ok = { code: '000000' }
  const { dir, calls, log, config } = setup(t, [login, pending.promise, ok])
  const client = new GWMClient(config, log, dir)
  const first = client.controlDoors('CLOSE')
  await new Promise(setImmediate)
  assert.equal(calls.length, 2)
  assert.equal((await client.controlTrunk('OPEN')).result, false)
  assert.equal(client.getLastSeqNo(), null)
  assert.equal(calls.length, 2)
  vi.setSystemTime(Date.now() + 5000)
  pending.resolve(ok)
  assert.equal((await first).result, true)
  vi.setSystemTime(Date.now() + 59999)
  assert.equal((await client.controlAC('ON')).result, false)
  assert.equal(calls.length, 2)
  vi.setSystemTime(Date.now() + 1)
  assert.equal((await client.controlAC('ON')).result, true)
  assert.equal(calls.length, 3)
})

test('concurrent controls share one attempt and failed login allows retry', async (t) => {
  const { dir, calls, log, config } = setup(t, [new Error('offline'), login, { code: '000000' }])
  const client = new GWMClient(config, log, dir)
  const results = await Promise.all([client.controlDoors('CLOSE'), client.controlAC('OFF')])
  assert.deepEqual(
    results.map((command) => command.result),
    [false, false],
  )
  assert.equal(calls.length, 1)
  assert.equal(client.getLastSeqNo(), null)
  assert.equal((await client.controlDoors('CLOSE')).result, true)
})

test('a failed command request releases the controls without recording a sequence number', async (t) => {
  const { dir, log, config, requests } = setup(t, [login, new Error('offline'), { code: '000000' }])
  const client = new GWMClient(config, log, dir)
  assert.equal((await client.controlTrunk('CLOSE')).result, false)
  assert.equal(client.getLastSeqNo(), null)
  assert.equal((await client.controlDoors('CLOSE')).result, true)
  assert.equal(requests.length, 3)
})

for (const phase of ['login', 'command']) {
  const outcome = phase === 'login' ? 'allows immediate retry' : 'starts the cooldown'
  test(`a ${phase} timeout ignores a late response and ${outcome}`, async (t) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const pending = Promise.withResolvers()
    const ok = { code: '000000' }
    const responses =
      phase === 'login' ? [pending.promise, login, ok] : [login, pending.promise, ok]
    const { dir, log, config, requests } = setup(t, responses)
    const client = new GWMClient(config, log, dir)
    if (phase === 'command') await client.authenticate()
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
    const first = client.controlDoors('CLOSE')
    await new Promise(setImmediate)
    expect(timeout).toHaveBeenCalledExactlyOnceWith(15_000)
    vi.setSystemTime(Date.now() + 15_000)
    deadline.abort()
    pending.resolve(phase === 'login' ? login : ok)
    assert.equal((await first).result, false)
    if (phase === 'command') {
      assert.equal((await client.controlDoors('CLOSE')).result, false)
      assert.equal(client.getLastSeqNo(), JSON.parse(requests[1].data).seqNo)
      vi.setSystemTime(Date.now() + 59_999)
      assert.equal((await client.controlTrunk('CLOSE')).result, false)
      assert.equal(requests.length, 2)
      vi.setSystemTime(Date.now() + 1)
    } else {
      assert.equal(client.getLastSeqNo(), null)
    }
    assert.equal((await client.controlTrunk('CLOSE')).result, true)
    assert.equal(requests.length, 3)
  })
}

test('legacy intervals remain valid in Homebridge', () => {
  const schema = require('../config.schema.json').schema.properties.refreshInterval
  assert.equal(schema.minimum, 30)
  assert.equal(schema.default, 900)
})

for (const [refreshInterval, expected] of [
  [undefined, 900],
  [NaN, 900],
  [30, 300],
  [299, 300],
  [300, 300],
  [900, 900],
  [1200, 1200],
  [2592000, 2147483],
]) {
  test(`discovery polls every ${expected}s for interval ${refreshInterval}`, async (t) => {
    const { log, config, api, lines } = setup(t, [login, good, good, good])
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const warnings = vi.spyOn(log, 'warn')
    const platform = new GWMPlatform(log, { ...config, refreshInterval }, api)
    await platform.discoverDevices()
    assert.ok(lines.some((line) => line.includes('every ' + expected + 's')))
    if (refreshInterval < 300) {
      assert.equal(warnings.mock.calls.length, 1)
      assert.match(warnings.mock.calls[0][0], new RegExp(refreshInterval + 's.*Using 300s'))
    } else assert.equal(warnings.mock.calls.length, 0)
    const requests = () => platform.client.getApiUsageStats().statusRequests
    await vi.advanceTimersByTimeAsync(expected * 1000 - 1)
    assert.equal(requests(), 1)
    await vi.advanceTimersByTimeAsync(1)
    assert.equal(requests(), 2)
    await vi.advanceTimersByTimeAsync(expected * 1000)
    assert.equal(requests(), 3)
  })
}

async function startControl(t, name, service, target, current, before, after) {
  const { api, calls, log, config } = setup(t, [login, before, { code: '000000' }, after])
  const platform = new GWMPlatform(log, config, api)
  const polling = vi.spyOn(global, 'setInterval').mockImplementation(() => {})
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
  assert.equal(polling.mock.calls.length, 1)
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

test('a numeric PIN stops discovery and prompts for a quoted string before login', async (t) => {
  const { log, config, api, calls, lines } = setup(t, [])
  const platform = new GWMPlatform(log, { ...config, pin: 1234 }, api)
  await platform.discoverDevices()
  assert.equal(calls.length, 0)
  assert.match(lines.at(-1), /PIN.*quoted string/)
  assert.doesNotMatch(lines.join(' '), /1234/)
})

test('login accepts a null refresh token and caches it as an empty string', async (t) => {
  const { dir, log, config } = setup(t, [
    { data: { accessToken: 'test-token', refreshToken: null } },
    good,
  ])
  const client = new GWMClient(config, log, dir)
  assert.equal((await client.getStatus())?.batteryLevel, 62)
  const cached = JSON.parse(readFileSync(join(dir, 'gwm-tokens.json'), 'utf8'))
  assert.equal(cached.refreshToken, '')
})

for (const refreshToken of [undefined, null]) {
  test(`an unexpired cache with refreshToken ${refreshToken} avoids another login`, async (t) => {
    const { dir, log, config, calls } = setup(t, [good])
    const cached = { accessToken: 'test-token', refreshToken, expiresAt: Date.now() + 3600000 }
    writeFileSync(join(dir, 'gwm-tokens.json'), JSON.stringify(cached))
    const client = new GWMClient(config, log, dir)
    assert.equal((await client.getStatus())?.batteryLevel, 62)
    assert.equal(client.getApiUsageStats().loginRequests, 0)
    assert.equal(calls.length, 1)
  })
}

test('a malformed token cache requires a fresh login', async (t) => {
  const { dir, log, config, calls } = setup(t, [login])
  const invalid = { accessToken: {}, refreshToken: 'test-refresh', expiresAt: Date.now() + 3600000 }
  writeFileSync(join(dir, 'gwm-tokens.json'), JSON.stringify(invalid))
  assert.equal(await new GWMClient(config, log, dir).authenticate(), true)
  assert.equal(calls.length, 1)
  assert.equal(await new GWMClient(config, log, dir).authenticate(), true)
  assert.equal(calls.length, 1)
})

for (const data of [
  { accessToken: 123 },
  { accessToken: 'test-token', refreshToken: 0 },
  { accessToken: 'test-token', refreshToken: false },
  { accessToken: 'test-token', refreshToken: {} },
  { accessToken: 'test-token', refreshToken: [] },
]) {
  test(`invalid login data ${JSON.stringify(data)} cannot authorize a status request`, async (t) => {
    const { dir, log, config, calls } = setup(t, [{ data }])
    const client = new GWMClient(config, log, dir)
    assert.equal(await client.getStatus(), null)
    assert.equal(calls.length, 1)
  })
}

test('missing token expiration falls back to one hour with a one-minute renewal window', async (t) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const { dir, log, config, calls } = setup(t, [
    { data: { accessToken: 'header.e30.signature' } },
    login,
  ])
  const client = new GWMClient(config, log, dir)
  assert.equal(await client.authenticate(), true)
  vi.setSystemTime(Date.now() + 59 * 60000 - 1)
  assert.equal(await client.authenticate(), true)
  assert.equal(calls.length, 1)
  vi.setSystemTime(Date.now() + 1)
  assert.equal(await client.authenticate(), true)
  assert.equal(calls.length, 2)
})

test('command responses expose only usable codes and messages', async (t) => {
  const result = { remoteType: '0', resultCode: '1' }
  const { dir, log, config } = setup(t, [
    login,
    { code: [], description: {} },
    { data: [{ remoteType: '0' }] },
    { data: [result] },
  ])
  const client = new GWMClient(config, log, dir)
  const command = await client.controlDoors('CLOSE')
  assert.equal(command.result, false)
  assert.equal(command.message, 'Unknown error')
  assert.equal(command.code, undefined)
  const sequence = client.getLastSeqNo()
  assert.equal(await client.getCommandResult(sequence), null)
  assert.deepEqual(await client.getCommandResult(sequence), result)
})

const report = (readings) => ({
  data: {
    items: Object.entries(readings).map(([name, value]) => ({ code: SENSOR_CODES[name], value })),
  },
})

async function discoverServices(t, settings = {}, initialError) {
  const readings = {
    ...Object.fromEntries(Object.keys(SENSOR_CODES).map((name) => [name, '0'])),
    batterySOC: '62',
    auxiliaryBattery: '83',
    tirePressureFrontLeft: '240',
  }
  const items = report(readings).data.items
  const { api, log, config, calls } = setup(t, [login, initialError ?? { data: { items } }])
  const platform = new GWMPlatform(log, { ...config, ...settings }, api)
  vi.spyOn(global, 'setInterval').mockImplementation(() => {})
  await platform.discoverDevices()
  const accessories = [...platform.accessories.values()]
  assert.equal(accessories.length, initialError ? 22 : 23)
  const sensor = (name, service, characteristic) => {
    const accessory = accessories.find((entry) => entry.displayName === 'GWM ' + name)
    return accessory
      .getService(api.hap.Service[service])
      .getCharacteristic(api.hap.Characteristic[characteristic])
  }
  return { sensor, Characteristic: api.hap.Characteristic, accessories, calls, hap: api.hap }
}

for (const initialError of [undefined, new Error('offline')]) {
  const state = initialError ? 'a failed initial refresh' : 'cached status'
  test(`HomeKit reads with ${state} make no extra cloud requests`, async (t) => {
    const { accessories, calls, hap } = await discoverServices(t, {}, initialError)
    assert.equal(calls.length, 2)
    for (const accessory of accessories) {
      const characteristics = accessory.services.flatMap((service) => service.characteristics)
      for (const characteristic of characteristics) {
        if (!characteristic.props.perms.includes(hap.Perms.PAIRED_READ)) continue
        await characteristic.handleGetRequest().catch((error) => {
          if (!initialError) throw error
          assert.equal(error, hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
        })
      }
    }
    assert.equal(calls.length, 2)
  })
}

test('HomeKit reports each battery percentage through its humidity sensor', async (t) => {
  const { sensor } = await discoverServices(t)
  const battery = sensor('Battery', 'HumiditySensor', 'CurrentRelativeHumidity')
  const auxiliary = sensor('12V Battery', 'HumiditySensor', 'CurrentRelativeHumidity')
  assert.equal(await battery.handleGetRequest(), 62)
  assert.equal(await auxiliary.handleGetRequest(), 83)
})

test('the cooling-only A/C displays the selected target as the current temperature', async (t) => {
  const { sensor, Characteristic } = await discoverServices(t, { acTemperature: 23 })
  const ac = (name) => sensor('Air Conditioner', 'HeaterCooler', name)
  const mode = ac('TargetHeaterCoolerState')
  const { COOL } = Characteristic.TargetHeaterCoolerState
  assert.deepEqual(mode.props.validValues, [COOL])
  assert.equal(await mode.handleGetRequest(), COOL)
  const current = ac('CurrentTemperature')
  const target = ac('CoolingThresholdTemperature')
  assert.equal(await current.handleGetRequest(), 23)
  assert.equal(await target.handleGetRequest(), 23)
  await target.handleSetRequest(19)
  assert.equal(current.value, 19)
  assert.equal(await current.handleGetRequest(), 19)
  assert.equal(await target.handleGetRequest(), 19)
})

for (const [unit, reading] of [
  [undefined, 34.8],
  ['psi', 34.8],
  ['kPa', 240],
  ['bar', 2.4],
  ['invalid', 34.8],
]) {
  test(`HomeKit displays 240 kPa as ${reading} with tirePressureUnit ${unit}`, async (t) => {
    const { sensor } = await discoverServices(t, { tirePressureUnit: unit })
    const pressure = sensor('Front Left Tire Pressure', 'LightSensor', 'CurrentAmbientLightLevel')
    assert.equal(await pressure.handleGetRequest(), reading)
  })
}

const tires = ['FrontLeft', 'FrontRight', 'RearLeft', 'RearRight']
const tireSensors = (prefix, label, characteristic, value, reading) =>
  tires.map((tire) => [
    prefix + tire,
    tire.replace(/(?=Left|Right)/, ' ') + label,
    characteristic,
    value,
    reading,
  ])
const sensors = [
  ['batterySOC', 'Battery', 'CurrentRelativeHumidity', '62', 62],
  ['auxiliaryBattery', '12V Battery', 'CurrentRelativeHumidity', '83', 83],
  ['evRange', 'EV Range', 'CurrentAmbientLightLevel', '120', 120],
  ['gasRange', 'Gas Range', 'CurrentAmbientLightLevel', '430', 430],
  ['odometer', 'Odometer', 'CurrentAmbientLightLevel', '15000', 15000],
  ['chargingStatus', 'Charging', 'ContactSensorState', '1', 0],
  ['chargerConnected', 'Charger', 'ContactSensorState', '1', 0],
  ...tireSensors('window', ' Window', 'ContactSensorState', '0', 1),
  ['sunroof', 'Sunroof', 'ContactSensorState', '1', 1],
  ...tireSensors('tirePressure', ' Tire Pressure', 'CurrentAmbientLightLevel', '240', 34.8),
  ...tireSensors('tireTemp', ' Tire Temp', 'CurrentTemperature', '31', 31),
]

async function pollSensors(t, responses, prepare = () => {}) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const { api, log, config, calls } = setup(t, [login, ...responses])
  const platform = new GWMPlatform(log, { ...config, refreshInterval: 300 }, api)
  prepare(platform, api, config)
  await platform.discoverDevices()
  const find = (name) =>
    [...platform.accessories.values()].find((entry) => entry.displayName === 'GWM ' + name)
  const read = (name, characteristic) =>
    find(name)
      .services.flatMap((service) => service.characteristics)
      .find((entry) => entry.UUID === api.hap.Characteristic[characteristic].UUID)
  const poll = () => vi.advanceTimersByTimeAsync(300_000)
  return { api, calls, find, read, poll }
}

test('a poll pushes every sensor reading to Apple Home before a read', async (t) => {
  const changed = Object.fromEntries(sensors.map(([code, , , value]) => [code, value]))
  const opposite = { ...changed, chargingStatus: '0', chargerConnected: '0', sunroof: '3' }
  for (const tire of tires) opposite['window' + tire] = '1'
  const { read, poll } = await pollSensors(t, [report(opposite), report(changed)])
  assert.equal(read('Charging', 'ContactSensorState').value, 1)
  const events = new Map()
  for (const [, name, characteristic] of sensors)
    read(name, characteristic).on('change', ({ newValue }) => events.set(name, newValue))
  await poll()
  for (const [, name, , , reading] of sensors) assert.equal(events.get(name), reading, name)
})

for (const [state, blank] of Object.entries({
  missing: () => [],
  empty: (code) => [[code, '']],
  blank: (code) => [[code, ' ']],
  'non-numeric': (code) => [[code, 'N/A']],
})) {
  test(`a ${state} sensor value is an error in Apple Home, not a reading`, async (t) => {
    const full = Object.fromEntries(sensors.map(([code, , , value]) => [code, value]))
    const partial = Object.fromEntries(sensors.flatMap(([code]) => blank(code)))
    const { api, read, poll } = await pollSensors(t, [
      report(full),
      report({ doorLock: '0', ...partial }),
    ])
    for (const [, name, characteristic, , reading] of sensors)
      assert.equal(await read(name, characteristic).handleGetRequest(), reading, name)
    await poll()
    for (const [, name, characteristic, , reading] of sensors) {
      const sensor = read(name, characteristic)
      await assert.rejects(
        sensor.handleGetRequest(),
        (status) => status === api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
        name,
      )
      assert.equal(sensor.value, reading, name)
    }
  })
}

test('zero stays a reading', async (t) => {
  const { read } = await pollSensors(t, [report({ batterySOC: '0', tireTempFrontLeft: '0' })])
  assert.equal(await read('Battery', 'CurrentRelativeHumidity').handleGetRequest(), 0)
  assert.equal(await read('Front Left Tire Temp', 'CurrentTemperature').handleGetRequest(), 0)
})

test('the sunroof appears once the car reports it', async (t) => {
  const { find, read, poll } = await pollSensors(t, [
    good,
    report({ sunroof: '3' }),
    report({ sunroof: '1' }),
  ])
  assert.equal(find('Sunroof'), undefined)
  await poll()
  assert.equal(await read('Sunroof', 'ContactSensorState').handleGetRequest(), 0)
  await poll()
  assert.equal(read('Sunroof', 'ContactSensorState').value, 1)
})

test('a cached sunroof the car does not report is kept and shows no reading', async (t) => {
  const { find, read } = await pollSensors(t, [good], (platform, api, config) =>
    platform.configureAccessory(
      new api.platformAccessory('GWM Sunroof', api.hap.uuid.generate(config.vin + '-sunroof')),
    ),
  )
  assert.ok(find('Sunroof'))
  await assert.rejects(read('Sunroof', 'ContactSensorState').handleGetRequest())
})

function restart(t, responses) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const { api, log, config, calls, lines } = setup(t, responses)
  const platform = new GWMPlatform(log, { ...config, refreshInterval: 300 }, api)
  const uuid = api.hap.uuid.generate(config.vin + '-door-lock')
  const door = new api.platformAccessory('GWM Door Lock', uuid)
  const lock = door.addService(api.hap.Service.LockMechanism)
  platform.configureAccessory(door)
  return {
    platform,
    calls,
    lines,
    refusal: api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
    target: lock.getCharacteristic(api.hap.Characteristic.LockTargetState),
    current: lock.getCharacteristic(api.hap.Characteristic.LockCurrentState),
    poll: () => vi.advanceTimersByTimeAsync(300_000),
  }
}

const unreachable = (status) =>
  Object.assign(new Error('unavailable'), status && { response: { status } })

for (const [reason, status] of Object.entries({ 'a network error': undefined, 'HTTP 503': 503 })) {
  test(`after ${reason} at startup, cached controls fail until a later poll signs in`, async (t) => {
    const { platform, calls, refusal, target, current, poll } = restart(t, [
      unreachable(status),
      unreachable(status),
      login,
      report({ doorLock: '0' }),
      { code: '000000' },
    ])
    await platform.discoverDevices()
    assert.equal(calls.length, 1)
    await assert.rejects(target.handleSetRequest(1), (error) => error === refusal)
    await assert.rejects(target.handleGetRequest(), (error) => error === refusal)
    assert.equal(calls.length, 2)
    assert.ok(!calls.includes('/vehicle/T5/sendCmd'))

    await poll()
    assert.equal(calls.length, 4)
    assert.equal(current.value, 1)
    await target.handleSetRequest(0)
    assert.equal(calls.at(-1), '/vehicle/T5/sendCmd')
  })
}

for (const [reason, response] of Object.entries({
  'a GWM code': { code: '607099' },
  'HTTP 401': unreachable(401),
  'HTTP 418': unreachable(418),
})) {
  test(`after ${reason} at startup, polling stays off and cached controls fail`, async (t) => {
    const { platform, calls, lines, refusal, target, poll } = restart(t, [response])
    await platform.discoverDevices()
    await poll()
    assert.equal(calls.length, 1)
    assert.match(lines.at(-1), /polling has not started/)
    await assert.rejects(target.handleGetRequest(), (error) => error === refusal)
  })
}

test('an accepted command starts polling after GWM refused the startup sign-in', async (t) => {
  const { platform, calls, target, current, poll } = restart(t, [
    { code: '607099' },
    login,
    { code: '000000' },
    report({ doorLock: '0' }),
  ])
  await platform.discoverDevices()
  await target.handleSetRequest(1)
  assert.equal(calls.length, 3)
  await poll()
  assert.equal(calls.length, 4)
  assert.equal(current.value, 1)
})

for (const [reason, refusal] of Object.entries({
  'a GWM code': { code: '607099' },
  'HTTP 401': unreachable(401),
})) {
  test(`${reason} on a retry after a startup outage stops polling until a command`, async (t) => {
    const { platform, calls, lines, target, current, poll } = restart(t, [
      unreachable(),
      refusal,
      login,
      { code: '000000' },
      report({ doorLock: '0' }),
    ])
    await platform.discoverDevices()
    await poll()
    assert.equal(calls.length, 2)
    assert.match(lines.at(-1), /polling has stopped/)
    await poll()
    await poll()
    assert.equal(calls.length, 2)

    await target.handleSetRequest(1)
    assert.equal(calls.length, 4)
    await poll()
    assert.equal(calls.length, 5)
    assert.equal(current.value, 1)
  })
}

test('controls are attached while the startup sign-in is pending', async (t) => {
  const pending = Promise.withResolvers()
  const { platform, calls, refusal, target } = restart(t, [pending.promise])
  const discovery = platform.discoverDevices()
  const tap = assert.rejects(target.handleSetRequest(1), (error) => error === refusal)
  pending.resolve(unreachable())
  await tap
  await discovery
  assert.equal(calls.length, 1)
})

for (const [request, { send, late }] of Object.entries({
  status: { send: (client) => client.getStatus(), late: good },
  'command result': {
    send: (client) => client.getCommandResult('sequence'),
    late: { data: [{ remoteType: '0', resultCode: '1' }] },
  },
})) {
  test(`a ${request} request stops waiting after 15 seconds`, async (t) => {
    const pending = Promise.withResolvers()
    const { dir, log, config, calls } = setup(t, [login, pending.promise])
    const client = new GWMClient(config, log, dir)
    await client.authenticate()
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
    const result = send(client)
    await new Promise(setImmediate)
    assert.equal(calls.length, 2)
    expect(timeout).toHaveBeenCalledExactlyOnceWith(15_000)
    deadline.abort()
    pending.resolve(late)
    assert.equal(await result, null)
  })
}
