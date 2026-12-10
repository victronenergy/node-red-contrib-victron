/* eslint-env jest */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { EventEmitter } = require('events')

// Runs the real victron-virtual node constructor against mocked D-Bus modules, to check what
// happens to the EV charger session timer across connect, reconnect and close.
jest.mock('dbus-native-victron', () => ({ createClient: jest.fn() }))
jest.mock('dbus-victron-virtual', () => ({ addSettings: jest.fn(), addVictronInterfaces: jest.fn() }))

const SETTINGS_RESULT = [null, ['evcharger:100']]
const CONFIG = { id: 'evcs1', device: 'evcs', evcs_charging_control: true, evcs_auto_session: true, default_values: true }

function mockBus () {
  const connection = new EventEmitter()
  connection.end = jest.fn()
  return {
    connection,
    exportInterface: jest.fn(),
    requestName: jest.fn(),
    releaseName: jest.fn((name, cb) => cb(null, 1)),
    invoke: jest.fn(),
    listNames: jest.fn(cb => cb(null, []))
  }
}

function createNode (persistLocation, config = CONFIG) {
  let Constructor
  const RED = {
    settings: { userDir: persistLocation, victronVirtual: { persistLocation } },
    httpAdmin: { get: jest.fn() },
    nodes: {
      registerType: jest.fn((type, ctor) => { Constructor = ctor }),
      createNode: jest.fn((node, config) => {
        const handlers = {}
        Object.assign(node, {
          id: config.id,
          wires: config.wires ?? [],
          updateWires (wires) { this.wires = wires ?? [] },
          handlers,
          on: (event, fn) => { handlers[event] = fn },
          status: jest.fn(),
          warn: jest.fn(),
          error: jest.fn(),
          send: jest.fn()
        })
      }),
      eachNode: jest.fn(),
      getNode: jest.fn()
    }
  }
  require('../src/nodes/victron-virtual')(RED)
  const node = {}
  Constructor.call(node, config)
  return node
}

const flush = () => jest.advanceTimersByTimeAsync(0)

describe('EV charger session timer lifecycle', () => {
  let persistLocation, stops, dbus, addSettings, addVictronInterfaces, evcs

  beforeEach(() => {
    // index.js keeps module-level state (node instances, cleanup timer), so load it fresh per test
    jest.resetModules()
    dbus = require('dbus-native-victron')
    ;({ addSettings, addVictronInterfaces } = require('dbus-victron-virtual'))
    evcs = require('../src/nodes/victron-virtual/device-type/evcs')
    jest.useFakeTimers()
    jest.spyOn(console, 'error').mockImplementation(() => {})
    process.env.NODE_RED_DBUS_ADDRESS = '127.0.0.1:7878'
    persistLocation = fs.mkdtempSync(path.join(os.tmpdir(), 'evcs-lifecycle-'))
    dbus.createClient.mockImplementation(() => mockBus())
    addVictronInterfaces.mockImplementation(() => ({ setValuesLocally: jest.fn(), emitS2Signal: jest.fn(), getValue: jest.fn(), removeSettings: jest.fn() }))
    stops = []
    jest.spyOn(evcs, 'startTimer').mockImplementation(() => {
      const stop = jest.fn()
      stops.push(stop)
      return stop
    })
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.clearAllTimers()
    jest.useRealTimers()
    delete process.env.NODE_RED_DBUS_ADDRESS
    fs.rmSync(persistLocation, { recursive: true, force: true })
  })

  test('starts one timer once set up', async () => {
    addSettings.mockResolvedValue(SETTINGS_RESULT)
    createNode(persistLocation)
    await flush()
    expect(evcs.startTimer).toHaveBeenCalledTimes(1)
  })

  test('does not start a timer when the node closed during setup', async () => {
    let resolveSettings
    addSettings.mockReturnValue(new Promise(resolve => { resolveSettings = resolve }))
    const node = createNode(persistLocation)
    await flush()

    node.handlers.close(jest.fn())
    resolveSettings(SETTINGS_RESULT)
    await flush()

    expect(evcs.startTimer).not.toHaveBeenCalled()
  })

  test('stops the old timer on a reconnect, also when the new setup fails', async () => {
    addSettings.mockResolvedValueOnce(SETTINGS_RESULT)
    createNode(persistLocation)
    await flush()
    expect(stops).toHaveLength(1)

    addSettings.mockRejectedValueOnce(new Error('settings write failed'))
    dbus.createClient.mock.results[0].value.connection.emit('end')
    await jest.advanceTimersByTimeAsync(1000)

    expect(dbus.createClient).toHaveBeenCalledTimes(2)
    expect(stops[0]).toHaveBeenCalled()
  })

  function createStartDisconnected (releaseName) {
    addSettings.mockResolvedValue(SETTINGS_RESULT)
    dbus.createClient.mockImplementation(() => {
      const bus = mockBus()
      bus.requestName.mockImplementation((name, flags, cb) => Promise.resolve().then(() => cb(null, 1)))
      if (releaseName) bus.releaseName.mockImplementation(releaseName)
      return bus
    })
    return createNode(persistLocation, { ...CONFIG, start_disconnected: true })
  }

  test('takes a start_disconnected charger offline through its presence hook', async () => {
    const onPresenceChange = jest.spyOn(evcs, 'onPresenceChange')
    const node = createStartDisconnected()
    await flush()

    expect(node.presenceConnected).toBe(false)
    expect(onPresenceChange).toHaveBeenCalledWith(expect.anything(), false)
  })

  test('warns when a start_disconnected charger cannot go offline', async () => {
    const node = createStartDisconnected((name, cb) => cb(new Error('bus error')))
    await flush()

    expect(node.presenceConnected).toBe(true)
    expect(node.warn).toHaveBeenCalledWith(expect.stringMatching(/start disconnected/))
  })

  test('stops the timer as soon as the connection ends', async () => {
    addSettings.mockResolvedValue(SETTINGS_RESULT)
    createNode(persistLocation)
    await flush()

    dbus.createClient.mock.results[0].value.connection.emit('end')
    expect(stops[0]).toHaveBeenCalled()
  })

  // Review on #616: the old setup replaced the live interface, setter and timer
  test('ignores a setup that finishes after the reconnect that replaced it', async () => {
    let resolveFirstSettings
    addSettings
      .mockReturnValueOnce(new Promise(resolve => { resolveFirstSettings = resolve }))
      .mockResolvedValue(SETTINGS_RESULT)
    const node = createNode(persistLocation)
    await flush()

    dbus.createClient.mock.results[0].value.connection.emit('end')
    await jest.advanceTimersByTimeAsync(1000)
    expect(stops).toHaveLength(1)
    const { iface, setValuesLocally } = node

    resolveFirstSettings(SETTINGS_RESULT)
    await flush()
    expect(stops).toHaveLength(1)
    expect(stops[0]).not.toHaveBeenCalled()
    expect(node.iface).toBe(iface)
    expect(node.setValuesLocally).toBe(setValuesLocally)

    node.handlers.close(jest.fn())
    expect(stops[0]).toHaveBeenCalled()
  })

  test('does not report a failure of a setup that a reconnect replaced', async () => {
    let rejectFirstSettings
    addSettings
      .mockReturnValueOnce(new Promise((resolve, reject) => { rejectFirstSettings = reject }))
      .mockResolvedValue(SETTINGS_RESULT)
    const node = createNode(persistLocation)
    await flush()

    dbus.createClient.mock.results[0].value.connection.emit('end')
    await jest.advanceTimersByTimeAsync(1000)
    node.status.mockClear()

    rejectFirstSettings(new Error('settings write failed'))
    await flush()
    expect(node.status).not.toHaveBeenCalled()
    expect(node.error).not.toHaveBeenCalled()
  })

  // Review on #616: the new interface loaded a snapshot up to 60 s old
  test('a reconnect continues from the latest values, not the last throttled save', async () => {
    addSettings.mockResolvedValue(SETTINGS_RESULT)
    const node = createNode(persistLocation)
    await flush()
    const [, , iface, , emitCallback] = addVictronInterfaces.mock.calls[0]
    const item = (p, value) => [p, [['Value', ['d', value]], ['Text', ['s', String(value)]]]]
    iface['Session/Energy'] = 5
    emitCallback('ItemsChanged', [item('/Session/Energy', 5)])

    dbus.createClient.mock.results[0].value.connection.emit('end')
    await jest.advanceTimersByTimeAsync(1000)

    expect(addVictronInterfaces).toHaveBeenCalledTimes(2)
    expect(node.iface).not.toBe(iface)
    expect(node.iface['Session/Energy']).toBe(5)
  })

  test('stops the timer on close', async () => {
    addSettings.mockResolvedValue(SETTINGS_RESULT)
    const node = createNode(persistLocation)
    await flush()

    node.handlers.close(jest.fn())
    expect(stops[0]).toHaveBeenCalled()
  })
})

describe('EV charger session across a restart', () => {
  let persistLocation, evcs

  beforeEach(() => {
    jest.resetModules()
    const dbus = require('dbus-native-victron')
    const { addSettings, addVictronInterfaces } = require('dbus-victron-virtual')
    evcs = require('../src/nodes/victron-virtual/device-type/evcs')
    jest.useFakeTimers()
    process.env.NODE_RED_DBUS_ADDRESS = '127.0.0.1:7878'
    persistLocation = fs.mkdtempSync(path.join(os.tmpdir(), 'evcs-restart-'))
    dbus.createClient.mockImplementation(() => mockBus())
    addSettings.mockResolvedValue(SETTINGS_RESULT)
    addVictronInterfaces.mockImplementation(() => ({ setValuesLocally: jest.fn(), emitS2Signal: jest.fn(), getValue: jest.fn(), removeSettings: jest.fn() }))
  })

  afterEach(() => {
    jest.clearAllTimers()
    jest.useRealTimers()
    delete process.env.NODE_RED_DBUS_ADDRESS
    fs.rmSync(persistLocation, { recursive: true, force: true })
  })

  test('a charger still charging after a restart continues its session', async () => {
    const saved = { Status: 2, 'Session/Energy': 5.2, 'Session/Time': 1200, ChargingTime: 1200 }
    fs.writeFileSync(path.join(persistLocation, `${CONFIG.id}.json`), JSON.stringify({ state: saved }))
    const node = createNode(persistLocation)
    await jest.advanceTimersByTimeAsync(0)

    const changes = evcs.onPropertiesChanged({ changes: { Status: 2 }, instance: node.iface, config: CONFIG })
    Object.assign(node.iface, changes)

    expect(node.iface).toMatchObject({ 'Session/Energy': 5.2, 'Session/Time': 1200, ChargingTime: 1200 })
  })
})

describe('EV charger S2 power measurement', () => {
  let persistLocation, addVictronInterfaces

  beforeEach(() => {
    jest.resetModules()
    const dbus = require('dbus-native-victron')
    const { addSettings } = require('dbus-victron-virtual')
    ;({ addVictronInterfaces } = require('dbus-victron-virtual'))
    jest.useFakeTimers()
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    process.env.NODE_RED_DBUS_ADDRESS = '127.0.0.1:7878'
    persistLocation = fs.mkdtempSync(path.join(os.tmpdir(), 'evcs-s2-'))
    dbus.createClient.mockImplementation(() => mockBus())
    addSettings.mockResolvedValue(SETTINGS_RESULT)
    addVictronInterfaces.mockImplementation(() => ({ setValuesLocally: jest.fn(), emitS2Signal: jest.fn(), getValue: jest.fn(), removeSettings: jest.fn() }))
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.clearAllTimers()
    jest.useRealTimers()
    delete process.env.NODE_RED_DBUS_ADDRESS
    fs.rmSync(persistLocation, { recursive: true, force: true })
  })

  const item = (p, value) => [p, [['Value', ['d', value]], ['Text', ['s', String(value)]]]]

  // Auto energy adds Ac/Energy/Forward, which is declared before Ac/Power, so the measured
  // path is not the first item of the signal.
  test('sends a measurement when the measured path is not the first changed item', async () => {
    const node = createNode(persistLocation, { id: 'evcs2', device: 'evcs', enable_s2support: true, outputs: 2, evcs_auto_energy: true })
    await jest.advanceTimersByTimeAsync(0)
    const [, , iface, , emitCallback] = addVictronInterfaces.mock.calls[0]
    node._s2PowerMeasurementActive = true
    node._s2PowerMeasurementCemId = 'cem-1'
    iface['Ac/Power'] = 7000

    emitCallback('ItemsChanged', [item('/Ac/Energy/Forward', 1.5), item('/Ac/Power', 7000)])

    expect(node.send).toHaveBeenCalledWith([null, {
      payload: { command: 'PowerMeasurement', cemId: 'cem-1', values: [{ commodity_quantity: 'ELECTRIC.POWER.3_PHASE_SYMMETRIC', value: 7000 }] }
    }])
  })
})

describe('PowerGuard output', () => {
  let persistLocation, dbus, addSettings, addVictronInterfaces

  beforeEach(() => {
    jest.resetModules()
    dbus = require('dbus-native-victron')
    ;({ addSettings, addVictronInterfaces } = require('dbus-victron-virtual'))
    jest.useFakeTimers()
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    process.env.NODE_RED_DBUS_ADDRESS = '127.0.0.1:7878'
    persistLocation = fs.mkdtempSync(path.join(os.tmpdir(), 'powerguard-'))
    dbus.createClient.mockImplementation(() => mockBus())
    addSettings.mockResolvedValue(SETTINGS_RESULT)
    addVictronInterfaces.mockImplementation(() => ({ setValuesLocally: jest.fn(), emitS2Signal: jest.fn(), getValue: jest.fn(), removeSettings: jest.fn() }))
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.clearAllTimers()
    jest.useRealTimers()
    delete process.env.NODE_RED_DBUS_ADDRESS
    fs.rmSync(persistLocation, { recursive: true, force: true })
  })

  const item = (p, value) => [p, [['Value', ['d', value]], ['Text', ['s', String(value)]]]]

  // Node-RED gives every output its list of wires
  const WIRED = [['next'], ['next'], ['next']]

  async function createDevice (config) {
    const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', wires: WIRED, ...config })
    await jest.advanceTimersByTimeAsync(0)
    const [, , iface, , emitCallback] = addVictronInterfaces.mock.calls[0]
    node.send.mockClear()
    return { node, iface, emitCallback }
  }

  test('sends the state on the PowerGuard output once set up', async () => {
    const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED })
    await jest.advanceTimersByTimeAsync(0)

    expect(node.send.mock.calls).toEqual([[[null, {
      topic: 'PowerGuard',
      connected: true,
      payload: { consumption: { active: false, power: -1, current: { L1: -1 } } }
    }]]])
  })

  // A new setup starts without limits; a flow still applying the old ones would limit forever.
  test('tells the flow that a reconnect ended the limits', async () => {
    const { node, iface } = await createDevice({ powerguard_consumption: true, outputs: 2 })
    iface['PowerGuard/Consumption/Active'] = 1

    dbus.createClient.mock.results[0].value.connection.emit('end')
    await jest.advanceTimersByTimeAsync(1000)

    expect(dbus.createClient).toHaveBeenCalledTimes(2)
    expect(node.send).toHaveBeenLastCalledWith([null, expect.objectContaining({
      topic: 'PowerGuard',
      payload: { consumption: { active: false, power: -1, current: { L1: -1 } } }
    })])
  })

  describe('when the flow takes the device offline and back online', () => {
    const NO_LIMITS = { consumption: { active: false, power: -1, current: { L1: -1 } } }
    const lastPowerGuardMessage = node => node.send.mock.calls.map(([outputs]) => outputs[1]).filter(Boolean).at(-1)

    beforeEach(() => {
      dbus.createClient.mockImplementation(() => {
        const bus = mockBus()
        bus.requestName.mockImplementation((name, flags, cb) => Promise.resolve().then(() => cb(null, 1)))
        return bus
      })
    })

    test.each([false, true])('ends the limits and tells the flow, connected = %s', async (connected) => {
      const { node, iface } = await createDevice({ powerguard_consumption: true, outputs: 2 })
      if (connected) {
        node.handlers.input({ connected: false }, null, jest.fn())
        await jest.advanceTimersByTimeAsync(0)
      }
      iface['PowerGuard/Consumption/Active'] = 1
      iface['PowerGuard/Consumption/Ac/Power'] = 3600

      node.handlers.input({ connected }, null, jest.fn())
      await jest.advanceTimersByTimeAsync(0)

      expect(lastPowerGuardMessage(node)).toEqual({ topic: 'PowerGuard', connected, payload: NO_LIMITS })
    })

    test('takes the device offline for a message that arrived during setup', async () => {
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED })
      node.handlers.input({ connected: false }, null, jest.fn())
      await jest.advanceTimersByTimeAsync(0)

      expect(node.presenceConnected).toBe(false)
      expect(lastPowerGuardMessage(node)).toEqual({ topic: 'PowerGuard', connected: false, payload: NO_LIMITS })
    })

    // Without a message the flow could keep applying the limits from before a reconnect
    test.each([
      ['cannot go offline', (bus) => bus.releaseName.mockImplementation((name, cb) => cb(new Error('bus error')))],
      ['cannot get its D-Bus name', (bus) => bus.requestName.mockImplementation((name, flags, cb) => Promise.resolve().then(() => cb(new Error('bus error'))))]
    ])('tells the flow about a start_disconnected device that %s', async (name, fail) => {
      dbus.createClient.mockImplementation(() => {
        const bus = mockBus()
        bus.requestName.mockImplementation((name, flags, cb) => Promise.resolve().then(() => cb(null, 1)))
        fail(bus)
        return bus
      })
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
      await jest.advanceTimersByTimeAsync(0)

      expect(lastPowerGuardMessage(node)).toEqual({ topic: 'PowerGuard', connected: true, payload: NO_LIMITS })
    })

    test('tells the flow that a start_disconnected device is offline, and never that it is online', async () => {
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
      await jest.advanceTimersByTimeAsync(0)

      const messages = node.send.mock.calls.map(([outputs]) => outputs[1]).filter(Boolean)
      expect(messages).toEqual([{ topic: 'PowerGuard', connected: false, payload: NO_LIMITS }])
    })
  })

  // The editor saves S2 and PowerGuard with 3 outputs; with 2 it is not clear which output is which.
  test('enables neither S2 nor PowerGuard on an EV charger with both but only 2 outputs, and says so', async () => {
    const { node, iface } = await createDevice({ powerguard_consumption: true, enable_s2support: true, outputs: 2 })
    const [, ifaceDesc] = addVictronInterfaces.mock.calls[0]

    expect(ifaceDesc.properties['S2/0/Rm']).toBeUndefined()
    expect(Object.keys(iface).filter(key => key.startsWith('PowerGuard/'))).toEqual([])
    expect(node.warn).toHaveBeenCalledWith(expect.stringMatching(/no PowerGuard output/))
  })

  const powerGuardKeys = iface => Object.keys(iface).filter(key => key.startsWith('PowerGuard/'))

  test.each([
    ['adds no PowerGuard paths without wires on the last output', { outputs: 2, wires: [['next'], []] }, false],
    ['adds no PowerGuard paths without any wires', { outputs: 2, wires: undefined }, false],
    ['adds the PowerGuard paths when only the S2 output is unwired', { enable_s2support: true, outputs: 3, wires: [['next'], [], ['next']] }, true],
    ['adds no PowerGuard paths when the PowerGuard output after S2 is unwired', { enable_s2support: true, outputs: 3, wires: [['next'], ['next'], []] }, false]
  ])('%s', async (name, config, added) => {
    const { node, iface } = await createDevice({ powerguard_consumption: true, ...config })

    expect(powerGuardKeys(iface).length > 0).toBe(added)
    expect(node.warn.mock.calls.some(([text]) => /no PowerGuard output/.test(text))).toBe(!added)
  })

  // A "Modified Nodes" deploy only rewires a node whose wires changed
  describe('when a deploy only rewires the node', () => {
    test.each([
      ['sets the device up again when the PowerGuard output loses its wires', [['next'], ['next']], [['next'], []], true],
      ['sets the device up again when the PowerGuard output gets wires', [['next'], []], [['next'], ['next']], true],
      ['does not set the device up again for other wires', [['next'], ['next']], [[], ['next']], false],
      ['sets an EV charger with S2 up again when its PowerGuard output loses its wires', [['next'], ['next'], ['next']], [['next'], ['next'], []], true],
      ['does not set an EV charger with S2 up again when its S2 output loses its wires', [['next'], ['next'], ['next']], [['next'], [], ['next']], false]
    ])('%s', async (name, wires, newWires, setUpAgain) => {
      const { node } = await createDevice({ powerguard_consumption: true, enable_s2support: wires.length === 3, outputs: wires.length, wires })
      const { connection } = dbus.createClient.mock.results[0].value

      node.updateWires(newWires)

      expect(node.wires).toEqual(newWires)
      expect(connection.end).toHaveBeenCalledTimes(setUpAgain ? 1 : 0)
    })

    test('does not set up a device again when its outputs do not match its options', async () => {
      const { node } = await createDevice({ powerguard_consumption: true, enable_s2support: true, outputs: 2, wires: [['next'], ['next']] })

      node.updateWires([['next'], []])

      expect(dbus.createClient.mock.results[0].value.connection.end).not.toHaveBeenCalled()
    })

    test('closes at once and does not connect again when closed right after a rewire', async () => {
      const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })
      const bus = dbus.createClient.mock.results[0].value

      node.updateWires([['next'], []])
      bus.connection.emit('end')
      const done = jest.fn()
      node.handlers.close(done)
      await jest.advanceTimersByTimeAsync(2000)

      expect(done).toHaveBeenCalled()
      expect(bus.releaseName).not.toHaveBeenCalled()
      expect(dbus.createClient).toHaveBeenCalledTimes(1)
    })

    test('does not set up a device without PowerGuard again', async () => {
      const { node } = await createDevice({ outputs: 1, wires: [['next']] })

      node.updateWires([[]])

      expect(dbus.createClient.mock.results[0].value.connection.end).not.toHaveBeenCalled()
    })

    test('the new setup follows the new wires', async () => {
      const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })

      node.updateWires([['next'], []])
      dbus.createClient.mock.results[0].value.connection.emit('end')
      await jest.advanceTimersByTimeAsync(1000)

      const [, , iface] = addVictronInterfaces.mock.calls[1]
      expect(powerGuardKeys(iface)).toEqual([])
    })
  })

  // A message that arrives before setup is applied once the device is online
  test('sends the setup state before a message that arrived during setup, which passes on as connected', async () => {
    const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED })
    node.handlers.input({ payload: { 'Ac/Power': 100 } }, null, jest.fn())
    await jest.advanceTimersByTimeAsync(0)

    expect(node.send.mock.calls.map(([[passthrough, powerGuard]]) => passthrough ? 'passthrough' : powerGuard.topic)).toEqual(['PowerGuard', 'passthrough'])
    expect(node.send.mock.calls[1][0][0].connected).toBe(true)
  })

  test('sends nothing on setup without PowerGuard', async () => {
    const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', outputs: 1 })
    await jest.advanceTimersByTimeAsync(0)

    expect(node.send).not.toHaveBeenCalled()
  })

  test('sends the limits of a 3-phase EV charger on the output after the passthrough', async () => {
    const { node, iface, emitCallback } = await createDevice({ evcs_nrofphases: 3, powerguard_consumption: true, powerguard_production: true, outputs: 2 })
    iface['PowerGuard/Consumption/Active'] = 1
    iface['PowerGuard/Consumption/Ac/L2/Current'] = 16

    emitCallback('ItemsChanged', [item('/PowerGuard/Consumption/Ac/L2/Current', 16)])

    expect(node.send.mock.calls).toEqual([[[null, {
      topic: 'PowerGuard',
      connected: true,
      payload: { consumption: { active: true, power: -1, current: { L1: -1, L2: 16, L3: -1 } } }
    }]]])
  })

  test('sends on the output after S2 when the EV charger has both', async () => {
    const { node, emitCallback } = await createDevice({ powerguard_consumption: true, enable_s2support: true, outputs: 3 })

    emitCallback('ItemsChanged', [item('/Ac/Power', 0), item('/PowerGuard/Consumption/Active', 0)])

    expect(node.send.mock.calls).toEqual([[[null, null, {
      topic: 'PowerGuard',
      connected: true,
      payload: { consumption: { active: false, power: -1, current: { L1: -1 } } }
    }]]])
  })

  test('limits the current on the phase of a single-phase EV charger', async () => {
    const { node, emitCallback } = await createDevice({ evcs_nrofphases: 1, evcs_phasesetting: 2, powerguard_consumption: true, outputs: 2 })

    emitCallback('ItemsChanged', [item('/PowerGuard/Consumption/Ac/L2/Current', -1)])

    expect(node.send.mock.calls[0][0][1].payload.consumption.current).toEqual({ L2: -1 })
  })

  test('sends the production limits of a PV inverter', async () => {
    addSettings.mockResolvedValue([null, ['pvinverter:100']])
    const { node, emitCallback } = await createDevice({ device: 'pvinverter', powerguard_consumption: true, powerguard_production: true, outputs: 2 })

    emitCallback('ItemsChanged', [item('/PowerGuard/Production/Ac/Power', -1)])

    expect(node.send.mock.calls).toEqual([[[null, {
      topic: 'PowerGuard',
      connected: true,
      payload: { production: { active: false, power: -1, current: { L1: -1 } } }
    }]]])
  })

  test('refuses an input for a PowerGuard direction the device does not have', async () => {
    const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })
    const { setValuesLocally } = addVictronInterfaces.mock.results[0].value
    const done = jest.fn()

    node.handlers.input({ payload: { 'PowerGuard/Production/Ac/Power': 5000 } }, null, done)
    await jest.advanceTimersByTimeAsync(1000)

    expect(setValuesLocally).not.toHaveBeenCalled()
    expect(node.warn).toHaveBeenCalledWith(expect.stringMatching(/PowerGuard\/Production\/Ac\/Power/))
    expect(done).toHaveBeenCalled()
  })

  test('sends the limits of a battery in both directions', async () => {
    addSettings.mockResolvedValue([null, ['battery:100']])
    const { node, emitCallback } = await createDevice({ device: 'battery', powerguard_consumption: true, powerguard_production: true, outputs: 2 })

    emitCallback('ItemsChanged', [item('/PowerGuard/Production/Ac/Power', 3000)])

    expect(node.send.mock.calls[0][0][1].payload).toEqual({
      consumption: { active: false, power: -1, current: {} },
      production: { active: false, power: -1, current: {} }
    })
  })

  // Without its output the flow never gets the limits, so PowerGuard must not see the device as controllable.
  test('adds no PowerGuard paths without a PowerGuard output, and says so', async () => {
    const { node, iface } = await createDevice({ powerguard_consumption: true, outputs: 1 })

    expect(Object.keys(iface).filter(key => key.startsWith('PowerGuard/'))).toEqual([])
    expect(node.warn).toHaveBeenCalledWith(expect.stringMatching(/no PowerGuard output/))
  })

  test('warns about the missing PowerGuard output once, not again on a reconnect', async () => {
    const { node } = await createDevice({ powerguard_consumption: true, outputs: 1 })

    dbus.createClient.mock.results[0].value.connection.emit('end')
    await jest.advanceTimersByTimeAsync(1000)

    expect(dbus.createClient).toHaveBeenCalledTimes(2)
    expect(node.warn.mock.calls.filter(([text]) => /no PowerGuard output/.test(text))).toHaveLength(1)
  })

  test('does not warn about the PowerGuard output when PowerGuard is off', async () => {
    const { node } = await createDevice({ outputs: 1 })

    expect(node.warn).not.toHaveBeenCalledWith(expect.stringMatching(/PowerGuard/))
  })

  // The last write wins, so a write from the flow must not land after a newer one from PowerGuard.
  test.each([
    ['PowerGuard/Consumption/Active', 0],
    ['PowerGuard/Consumption/Active', 1],
    ['PowerGuard/Consumption/Ac/Power', 3600],
    ['PowerGuard/Consumption/Ac/L1/Current', 10]
  ])('applies %s = %d from the flow without waiting for the input debounce', async (path, value) => {
    const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })
    const { setValuesLocally } = addVictronInterfaces.mock.results[0].value

    node.handlers.input({ payload: { [path]: value } }, null, jest.fn())

    expect(setValuesLocally).toHaveBeenCalledWith({ [path]: value })
  })

  test('sends nothing for other paths', async () => {
    const { node, emitCallback } = await createDevice({ powerguard_consumption: true, outputs: 2 })

    emitCallback('ItemsChanged', [item('/Ac/Power', 7000)])

    expect(node.send).not.toHaveBeenCalled()
  })
})
