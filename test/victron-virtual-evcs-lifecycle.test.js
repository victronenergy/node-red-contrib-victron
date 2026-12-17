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

// Node-RED's runtime events and the node constructor of the latest createNode
let redEvents, NodeConstructor

function createNode (persistLocation, config = CONFIG) {
  let Constructor
  redEvents = new EventEmitter()
  const RED = {
    events: redEvents,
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
  NodeConstructor = Constructor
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

  // PowerGuard expects a device that comes back to have its old limits, and releases them itself
  test('keeps the limits through a reconnect and tells the flow', async () => {
    const LIMITS = { 'PowerGuard/Consumption/Active': 1, 'PowerGuard/Consumption/Ac/Power': 3600, 'PowerGuard/Consumption/Ac/L1/Current': 16 }
    const { node, iface } = await createDevice({ powerguard_consumption: true, outputs: 2 })
    Object.assign(iface, LIMITS)

    dbus.createClient.mock.results[0].value.connection.emit('end')
    await jest.advanceTimersByTimeAsync(1000)

    expect(dbus.createClient).toHaveBeenCalledTimes(2)
    expect(addVictronInterfaces.mock.calls[1][2]).toMatchObject(LIMITS)
    expect(node.send).toHaveBeenLastCalledWith([null, expect.objectContaining({
      topic: 'PowerGuard',
      payload: { consumption: { active: true, power: 3600, current: { L1: 16 } } }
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

    test.each([false, true])('keeps the limits and tells the flow, connected = %s', async (connected) => {
      const { node, iface } = await createDevice({ powerguard_consumption: true, outputs: 2 })
      if (connected) {
        node.handlers.input({ connected: false }, null, jest.fn())
        await jest.advanceTimersByTimeAsync(0)
      }
      iface['PowerGuard/Consumption/Active'] = 1
      iface['PowerGuard/Consumption/Ac/Power'] = 3600

      node.handlers.input({ connected }, null, jest.fn())
      await jest.advanceTimersByTimeAsync(0)

      expect(lastPowerGuardMessage(node)).toEqual({ topic: 'PowerGuard', connected, payload: { consumption: { active: true, power: 3600, current: { L1: -1 } } } })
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
      ['cannot go offline', true, (bus) => bus.releaseName.mockImplementation((name, cb) => cb(new Error('bus error')))],
      ['cannot get its D-Bus name', false, (bus) => bus.requestName.mockImplementation((name, flags, cb) => Promise.resolve().then(() => cb(new Error('bus error'))))]
    ])('tells the flow about a start_disconnected device that %s', async (name, connected, fail) => {
      dbus.createClient.mockImplementation(() => {
        const bus = mockBus()
        bus.requestName.mockImplementation((name, flags, cb) => Promise.resolve().then(() => cb(null, 1)))
        fail(bus)
        return bus
      })
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
      await jest.advanceTimersByTimeAsync(0)

      expect(node.presenceConnected).toBe(connected)
      expect(lastPowerGuardMessage(node)).toEqual({ topic: 'PowerGuard', connected, payload: NO_LIMITS })
      // An offline device stops counting energy
      expect(addVictronInterfaces.mock.calls[0][2]._offlineSince != null).toBe(!connected)
    })

    test('tries the D-Bus name again for a message that brings a start_disconnected device online after it could not get the name', async () => {
      dbus.createClient.mockImplementation(() => {
        const bus = mockBus()
        bus.requestName.mockImplementationOnce((name, flags, cb) => Promise.resolve().then(() => cb(new Error('bus error'))))
          .mockImplementation((name, flags, cb) => Promise.resolve().then(() => cb(null, 1)))
        return bus
      })
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
      await jest.advanceTimersByTimeAsync(0)
      node.handlers.input({ connected: true }, null, jest.fn())
      await jest.advanceTimersByTimeAsync(0)

      expect(dbus.createClient.mock.results[0].value.requestName).toHaveBeenCalledTimes(2)
      expect(lastPowerGuardMessage(node)).toEqual({ topic: 'PowerGuard', connected: true, payload: NO_LIMITS })
    })

    describe('a presence change that a reconnect overtook', () => {
      test.each([
        ['a reconnect', node => dbus.createClient.mock.results[0].value.connection.emit('end')],
        ['close', node => node.handlers.close.call(node, jest.fn())]
      ])('completes a msg.connected that waits for D-Bus at %s', async (name, interrupt) => {
        const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })
        node.handlers.input({ connected: false }, null, jest.fn())
        await jest.advanceTimersByTimeAsync(0)
        dbus.createClient.mock.results[0].value.requestName.mockImplementation(() => {})
        const done = jest.fn()
        node.handlers.input({ connected: true }, null, done)
        await jest.advanceTimersByTimeAsync(0)

        interrupt(node)

        expect(done).toHaveBeenCalled()
      })

      // The ended connection may never answer the release
      test.each([
        ['a reconnect', node => dbus.createClient.mock.results[0].value.connection.emit('end')],
        ['close', node => node.handlers.close.call(node, jest.fn())]
      ])('completes a msg.connected that releases the name at %s', async (name, interrupt) => {
        const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })
        dbus.createClient.mock.results[0].value.releaseName.mockImplementation(() => {})
        const done = jest.fn()
        node.handlers.input({ connected: false }, null, done)
        await jest.advanceTimersByTimeAsync(0)

        interrupt(node)

        expect(done).toHaveBeenCalled()
      })

      // The new setup comes online by itself, and the old answer is about a connection that ended
      test('leaves the new device alone when the old setup releases its name', async () => {
        let answerRelease
        const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })
        dbus.createClient.mock.results[0].value.releaseName.mockImplementation((name, cb) => { answerRelease = cb })
        node.handlers.input({ connected: false }, null, jest.fn())
        node.handlers.input({ connected: true }, null, jest.fn())
        await jest.advanceTimersByTimeAsync(0)

        dbus.createClient.mock.results[0].value.connection.emit('end')
        await jest.advanceTimersByTimeAsync(1000)
        node.status.mockClear()
        answerRelease(null, 1)
        await jest.advanceTimersByTimeAsync(0)

        expect(node.presenceConnected).toBe(true)
        expect(node.status).not.toHaveBeenCalled()
        expect(dbus.createClient.mock.results[1].value.requestName).toHaveBeenCalledTimes(1)
      })

      // A start_disconnected setup stays offline, whatever the flow asked the old setup
      test('does not bring a start_disconnected device online for a request to the old setup', async () => {
        let answerRelease
        const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
        await jest.advanceTimersByTimeAsync(0)
        node.handlers.input({ connected: true }, null, jest.fn())
        await jest.advanceTimersByTimeAsync(0)
        dbus.createClient.mock.results[0].value.releaseName.mockImplementation((name, cb) => { answerRelease = cb })
        node.handlers.input({ connected: false }, null, jest.fn())
        node.handlers.input({ connected: true }, null, jest.fn())
        await jest.advanceTimersByTimeAsync(0)

        dbus.createClient.mock.results[0].value.connection.emit('end')
        await jest.advanceTimersByTimeAsync(1000)
        answerRelease(null, 1)
        await jest.advanceTimersByTimeAsync(0)

        expect(node.presenceConnected).toBe(false)
        expect(dbus.createClient.mock.results[1].value.requestName).toHaveBeenCalledTimes(1)
      })

      test('does not send the limits of a PowerGuard write to the old device', async () => {
        const { node, emitCallback } = await createDevice({ powerguard_consumption: true, outputs: 2 })

        dbus.createClient.mock.results[0].value.connection.emit('end')
        emitCallback('ItemsChanged', [item('/PowerGuard/Consumption/Active', 1)])
        redEvents.emit('flows:started')

        expect(node.send).not.toHaveBeenCalled()
      })
    })

    describe('the D-Bus name answer of a setup that a reconnect replaced', () => {
      async function reconnectBeforeNameAnswer (config) {
        let answerOld
        dbus.createClient.mockImplementationOnce(() => {
          const bus = mockBus()
          bus.requestName.mockImplementation((name, flags, cb) => { answerOld = cb })
          return bus
        })
        jest.spyOn(console, 'error').mockImplementation(() => {})
        const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, ...config })
        await jest.advanceTimersByTimeAsync(0)
        dbus.createClient.mock.results[0].value.connection.emit('error', new Error('connection reset'))
        await jest.advanceTimersByTimeAsync(1000)
        expect(dbus.createClient).toHaveBeenCalledTimes(2)
        return { node, answerOld }
      }

      test('does not take the device offline', async () => {
        const { node, answerOld } = await reconnectBeforeNameAnswer({ start_disconnected: true })
        node.handlers.input({ connected: true }, null, jest.fn())
        await jest.advanceTimersByTimeAsync(0)

        answerOld(null, 1)
        await jest.advanceTimersByTimeAsync(0)

        expect(node.presenceConnected).toBe(true)
      })

      test('does not report an error', async () => {
        const { node, answerOld } = await reconnectBeforeNameAnswer({})

        answerOld(new Error('bus error'))
        await jest.advanceTimersByTimeAsync(0)

        expect(node.warn).not.toHaveBeenCalledWith(expect.stringMatching(/Could not request service name/))
        expect(node.presenceConnected).toBe(true)
      })
    })

    test('tells the flow that a start_disconnected device is offline, and never that it is online', async () => {
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
      await jest.advanceTimersByTimeAsync(0)

      const messages = node.send.mock.calls.map(([outputs]) => outputs[1]).filter(Boolean)
      expect(messages).toEqual([{ topic: 'PowerGuard', connected: false, payload: NO_LIMITS }])
    })

    test('passes on a message that arrived during setup of a start_disconnected device as offline', async () => {
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
      node.handlers.input({ payload: { 'Ac/Power': 100 } }, null, jest.fn())
      await jest.advanceTimersByTimeAsync(0)

      expect(node.send.mock.calls.map(([outputs]) => outputs.find(Boolean).connected)).toEqual([false, false])
    })

    test('holds a message back while a start_disconnected device goes offline', async () => {
      let answerNameRequest
      dbus.createClient.mockImplementation(() => {
        const bus = mockBus()
        bus.requestName.mockImplementation((name, flags, cb) => { answerNameRequest = cb })
        return bus
      })
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
      await jest.advanceTimersByTimeAsync(0)

      node.handlers.input({ payload: { 'Ac/Power': 100 } }, null, jest.fn())
      expect(node.send).not.toHaveBeenCalled()
      answerNameRequest(null, 1)
      await jest.advanceTimersByTimeAsync(0)

      expect(node.send.mock.calls.map(([outputs]) => outputs.find(Boolean).connected)).toEqual([false, false])
    })

    test('brings a start_disconnected device online for a message that arrived during a reconnect', async () => {
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
      await jest.advanceTimersByTimeAsync(0)
      dbus.createClient.mock.results[0].value.connection.emit('end')
      node.handlers.input({ connected: true }, null, jest.fn())
      await jest.advanceTimersByTimeAsync(1000)

      expect(dbus.createClient).toHaveBeenCalledTimes(2)
      expect(node.presenceConnected).toBe(true)
    })

    test('brings a start_disconnected device online for a message that arrived during setup', async () => {
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
      node.handlers.input({ connected: true }, null, jest.fn())
      await jest.advanceTimersByTimeAsync(0)

      expect(node.presenceConnected).toBe(true)
      expect(lastPowerGuardMessage(node)).toEqual({ topic: 'PowerGuard', connected: true, payload: NO_LIMITS })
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
  describe('after a deploy', () => {
    // PowerGuard writes the limits only when they change, so a node on the PowerGuard output that
    // a deploy restarted, also one behind a junction or link node, could wait minutes
    test('sends the state', async () => {
      const { node, iface } = await createDevice({ powerguard_consumption: true, outputs: 2 })
      iface['PowerGuard/Consumption/Active'] = 1
      iface['PowerGuard/Consumption/Ac/Power'] = 3600

      redEvents.emit('flows:started')
      redEvents.emit('flows:started')

      expect(node.send.mock.calls).toEqual(Array(2).fill([[null, {
        topic: 'PowerGuard',
        connected: true,
        payload: { consumption: { active: true, power: 3600, current: { L1: -1 } } }
      }]]))
    })

    test('sends nothing once the node closed', async () => {
      const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })

      node.handlers.close.call(node, jest.fn())
      redEvents.emit('flows:started')

      expect(node.send).not.toHaveBeenCalled()
    })

    test('sends nothing while the device is being set up again', async () => {
      const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })

      dbus.createClient.mock.results[0].value.connection.emit('end')
      redEvents.emit('flows:started')

      expect(node.send).not.toHaveBeenCalled()
    })

    // The flow must not hear that the device is online when it goes offline right away
    test('sends nothing before a start_disconnected device is offline', async () => {
      let answerRelease
      dbus.createClient.mockImplementationOnce(() => {
        const bus = mockBus()
        bus.requestName.mockImplementation((name, flags, cb) => Promise.resolve().then(() => cb(null, 1)))
        bus.releaseName.mockImplementation((name, cb) => { answerRelease = cb })
        return bus
      })
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
      await jest.advanceTimersByTimeAsync(0)

      redEvents.emit('flows:started')
      answerRelease(null, 1)
      await jest.advanceTimersByTimeAsync(0)
      redEvents.emit('flows:started')

      expect(node.send.mock.calls.map(([outputs]) => outputs[1].connected)).toEqual([false, false])
    })

    test('sends a PowerGuard write before a start_disconnected device is offline with the offline state', async () => {
      let answerRelease
      dbus.createClient.mockImplementationOnce(() => {
        const bus = mockBus()
        bus.requestName.mockImplementation((name, flags, cb) => Promise.resolve().then(() => cb(null, 1)))
        bus.releaseName.mockImplementation((name, cb) => { answerRelease = cb })
        return bus
      })
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED, start_disconnected: true })
      await jest.advanceTimersByTimeAsync(0)
      const [, , iface, , emitCallback] = addVictronInterfaces.mock.calls[0]

      iface['PowerGuard/Consumption/Active'] = 1
      emitCallback('ItemsChanged', [item('/PowerGuard/Consumption/Active', 1)])
      answerRelease(null, 1)
      await jest.advanceTimersByTimeAsync(0)

      expect(node.send.mock.calls.map(([outputs]) => outputs[1])).toEqual([
        expect.objectContaining({ connected: false, payload: expect.objectContaining({ consumption: expect.objectContaining({ active: true }) }) })
      ])
    })

    // Node's EventEmitter warns about a leak from 11 listeners on
    test('adds one listener for all devices', async () => {
      await createDevice({ powerguard_consumption: true, outputs: 2 })
      for (let i = 0; i < 11; i++) NodeConstructor.call({}, { ...CONFIG, id: `pg${i + 2}`, device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED })

      expect(redEvents.listenerCount('flows:started')).toBe(1)
    })
  })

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

    // The paths are new to the device, as when PowerGuard first sees it
    test('starts without limits when the PowerGuard output gets its wires back', async () => {
      const { node, iface } = await createDevice({ powerguard_consumption: true, outputs: 2, wires: [['next'], ['next']] })
      iface['PowerGuard/Consumption/Active'] = 1

      for (const [setup, wires] of [[0, []], [1, ['next']]]) {
        node.updateWires([['next'], wires])
        dbus.createClient.mock.results[setup].value.connection.emit('end')
        await jest.advanceTimersByTimeAsync(1000)
      }

      expect(addVictronInterfaces.mock.calls[2][2]).toMatchObject({ 'PowerGuard/Consumption/Active': 0, 'PowerGuard/Consumption/Ac/Power': -1 })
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

    // A connection that is ending does not answer releaseName, so close would wait for its timeout
    test('closes at once when closed after a rewire, before the connection ended', async () => {
      const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })
      const bus = dbus.createClient.mock.results[0].value

      bus.releaseName.mockImplementation(() => {})
      node.updateWires([['next'], []])
      const done = jest.fn()
      node.handlers.close.call(node, done)

      expect(done).toHaveBeenCalled()
      expect(bus.releaseName).not.toHaveBeenCalled()
    })

    test('applies a message that arrives before the connection ended to the new device', async () => {
      const ACTIVE = { 'PowerGuard/Consumption/Active': 1 }
      const { node } = await createDevice({ powerguard_consumption: true, outputs: 2, wires: [['next'], []] })

      node.updateWires([['next'], ['next']])
      node.handlers.input({ payload: ACTIVE }, null, jest.fn())
      dbus.createClient.mock.results[0].value.connection.emit('end')
      await jest.advanceTimersByTimeAsync(1000)

      const [before, after] = addVictronInterfaces.mock.results.map(({ value }) => value)
      expect(node.warn).not.toHaveBeenCalledWith(expect.stringMatching(/^Refused/))
      expect(before.setValuesLocally).not.toHaveBeenCalled()
      expect(after.setValuesLocally).toHaveBeenCalledWith(ACTIVE)
    })

    test('ignores a start_disconnected device going offline when the rewire came first', async () => {
      let answerRelease
      dbus.createClient.mockImplementationOnce(() => {
        const bus = mockBus()
        bus.requestName.mockImplementation((name, flags, cb) => Promise.resolve().then(() => cb(null, 1)))
        bus.releaseName.mockImplementation((name, cb) => { answerRelease = cb })
        return bus
      })
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: [['next'], ['next']], start_disconnected: true })
      await jest.advanceTimersByTimeAsync(0)

      node.updateWires([['next'], []])
      node.send.mockClear()
      node.handlers.input({ payload: { 'Ac/Power': 100 } }, null, jest.fn())
      answerRelease(null)
      await jest.advanceTimersByTimeAsync(0)

      expect(node.send).not.toHaveBeenCalled()
      expect(addVictronInterfaces.mock.results[0].value.setValuesLocally).not.toHaveBeenCalled()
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

  describe('a message that arrives during a reconnect', () => {
    const ACTIVE = { 'PowerGuard/Consumption/Active': 1 }

    test('is applied to the new device', async () => {
      const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })
      dbus.createClient.mock.results[0].value.connection.emit('end')
      node.handlers.input({ payload: ACTIVE }, null, jest.fn())
      await jest.advanceTimersByTimeAsync(1000)

      const [before, after] = addVictronInterfaces.mock.results.map(({ value }) => value)
      expect(before.setValuesLocally).not.toHaveBeenCalled()
      expect(after.setValuesLocally).toHaveBeenCalledWith(ACTIVE)
    })

    test('is completed when the node closes before the new setup', async () => {
      const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })
      dbus.createClient.mock.results[0].value.connection.emit('end')
      const done = jest.fn()
      node.handlers.input({ payload: ACTIVE }, null, done)

      node.handlers.close(jest.fn())

      expect(done).toHaveBeenCalled()
    })

    // The connection of that setup has ended, so its device would never be on the bus
    test('is not applied by a setup that was still in progress when the connection ended', async () => {
      let resolveSettings
      addSettings.mockReturnValueOnce(new Promise(resolve => { resolveSettings = resolve }))
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED })
      await jest.advanceTimersByTimeAsync(0)
      dbus.createClient.mock.results[0].value.connection.emit('end')
      node.handlers.input({ payload: ACTIVE }, null, jest.fn())

      resolveSettings(SETTINGS_RESULT)
      await jest.advanceTimersByTimeAsync(0)
      expect(addVictronInterfaces).not.toHaveBeenCalled()

      await jest.advanceTimersByTimeAsync(1000)
      expect(addVictronInterfaces.mock.results[0].value.setValuesLocally).toHaveBeenCalledWith(ACTIVE)
    })

    test('is not failed by a setup that fails after its connection ended', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {})
      let rejectSettings
      addSettings.mockReturnValueOnce(new Promise((resolve, reject) => { rejectSettings = reject }))
      const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED })
      await jest.advanceTimersByTimeAsync(0)
      dbus.createClient.mock.results[0].value.connection.emit('end')
      const done = jest.fn()
      node.handlers.input({ payload: ACTIVE }, null, done)

      rejectSettings(new Error('connection closed'))
      await jest.advanceTimersByTimeAsync(1000)

      expect(done).not.toHaveBeenCalledWith(expect.any(Error))
      expect(addVictronInterfaces.mock.results[0].value.setValuesLocally).toHaveBeenCalledWith(ACTIVE)
    })

    // No retry follows a failed setup, so a queued message would wait forever
    test.each([
      ['the settings fail', () => addSettings.mockRejectedValueOnce(new Error('settings write failed'))],
      ['its device instance is invalid', () => addSettings.mockResolvedValueOnce([null, ['generator']])]
    ])('is completed with an error when the new setup fails because %s, as are later messages', async (name, fail) => {
      jest.spyOn(console, 'error').mockImplementation(() => {})
      const { node } = await createDevice({ powerguard_consumption: true, outputs: 2 })
      fail()
      dbus.createClient.mock.results[0].value.connection.emit('end')
      const done = jest.fn()
      node.handlers.input({ payload: ACTIVE }, null, done)
      await jest.advanceTimersByTimeAsync(1000)

      expect(done).toHaveBeenCalledWith(expect.any(Error))
      const later = jest.fn()
      node.handlers.input({ payload: ACTIVE }, null, later)
      node.handlers.input({ connected: false }, null, later)
      expect(later.mock.calls).toEqual([[expect.any(Error)], [expect.any(Error)]])
      // The old device is gone with its connection
      expect(addVictronInterfaces.mock.results[0].value.setValuesLocally).not.toHaveBeenCalled()
      expect(dbus.createClient.mock.results[1].value.releaseName).not.toHaveBeenCalled()
    })
  })

  test('handles messages again once a reconnect after a failed setup succeeds', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    addSettings.mockRejectedValueOnce(new Error('settings write failed'))
    const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED })
    await jest.advanceTimersByTimeAsync(0)
    dbus.createClient.mock.results[0].value.connection.emit('end')
    await jest.advanceTimersByTimeAsync(1000)

    const done = jest.fn()
    node.handlers.input({ payload: { 'PowerGuard/Consumption/Active': 1 } }, null, done)

    expect(done).not.toHaveBeenCalledWith(expect.any(Error))
    expect(addVictronInterfaces.mock.results[0].value.setValuesLocally).toHaveBeenCalled()
  })

  test('completes a message that arrived during setup with an error when setup fails, as later ones', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    addSettings.mockRejectedValueOnce(new Error('settings write failed'))
    const node = createNode(persistLocation, { id: 'pg1', device: 'evcs', powerguard_consumption: true, outputs: 2, wires: WIRED })
    const done = jest.fn()
    node.handlers.input({ payload: { 'Ac/Power': 100 } }, null, done)
    await jest.advanceTimersByTimeAsync(0)

    expect(done).toHaveBeenCalledWith(expect.any(Error))
    const later = jest.fn()
    node.handlers.input({ connected: true }, null, later)
    expect(later).toHaveBeenCalledWith(expect.any(Error))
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

  // The PowerGuard API is for AC loads; a battery is limited at its charger
  test('gives a battery no PowerGuard paths, also with the options set', async () => {
    addSettings.mockResolvedValue([null, ['battery:100']])
    const { node, iface } = await createDevice({ device: 'battery', powerguard_consumption: true, powerguard_production: true, outputs: 2 })

    expect(Object.keys(iface).filter(key => key.startsWith('PowerGuard/'))).toEqual([])
    expect(node.warn).not.toHaveBeenCalledWith(expect.stringMatching(/PowerGuard/))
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

  test('warns again when the PowerGuard output loses its wires after it had them', async () => {
    const { node } = await createDevice({ powerguard_consumption: true, outputs: 2, wires: [['next'], []] })
    for (const [setup, wires] of [[0, [['next'], ['n']]], [1, [['next'], []]]]) {
      node.updateWires(wires)
      dbus.createClient.mock.results[setup].value.connection.emit('end')
      await jest.advanceTimersByTimeAsync(1000)
    }

    expect(dbus.createClient).toHaveBeenCalledTimes(3)
    expect(node.warn.mock.calls.filter(([text]) => /no PowerGuard output/.test(text))).toHaveLength(2)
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
