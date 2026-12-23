/* eslint-env jest */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { EventEmitter } = require('events')

// Runs the real victron-virtual node and the real dbus-victron-virtual interfaces on a mocked
// bus, so a write arrives the way PowerGuard sends it: SetValue on the path's own object.
jest.mock('dbus-native-victron', () => ({ createClient: jest.fn() }))
jest.mock('dbus-victron-virtual', () => ({ ...jest.requireActual('dbus-victron-virtual'), addSettings: jest.fn() }))

const START = { active: false, power: -1 }

describe('PowerGuard on a virtual device', () => {
  let persistLocation, bus

  beforeEach(() => {
    // index.js keeps module-level state (node instances, cleanup timer), so load it fresh per test
    jest.resetModules()
    jest.useFakeTimers()
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
    process.env.NODE_RED_DBUS_ADDRESS = '127.0.0.1:7878'
    persistLocation = fs.mkdtempSync(path.join(os.tmpdir(), 'powerguard-'))
    bus = {
      connection: Object.assign(new EventEmitter(), { end: jest.fn() }),
      exportInterface: jest.fn(),
      requestName: jest.fn(),
      listNames: jest.fn(cb => cb(null, []))
    }
    require('dbus-native-victron').createClient.mockReturnValue(bus)
    require('dbus-victron-virtual').addSettings.mockImplementation(async (bus, [setting]) => [null, [setting.default]])
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.clearAllTimers()
    jest.useRealTimers()
    delete process.env.NODE_RED_DBUS_ADDRESS
    fs.rmSync(persistLocation, { recursive: true, force: true })
  })

  async function createNode (config) {
    let Constructor
    const RED = {
      settings: { userDir: persistLocation, victronVirtual: { persistLocation } },
      httpAdmin: { get: jest.fn() },
      nodes: {
        registerType: jest.fn((type, ctor) => { Constructor = ctor }),
        createNode: jest.fn((node, config) => {
          const handlers = {}
          Object.assign(node, {
            id: 'node1',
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
    await jest.advanceTimersByTimeAsync(0)
    return node
  }

  const dbusPaths = () => bus.exportInterface.mock.calls.map(([, path]) => path).filter(path => path.startsWith('/PowerGuard/'))
  const setValue = (path, type, value) => bus.exportInterface.mock.calls
    .find(([, exported]) => exported === path)[0].SetValue([[{ type }], [value]])

  test.each([
    {
      name: '3-phase EV charger',
      config: { device: 'evcs', evcs_nrofphases: 3, powerguard_consumption: true, outputs: 2 },
      paths: ['Active', 'Ac/Power', 'Ac/L1/Current', 'Ac/L2/Current', 'Ac/L3/Current'].map(p => `/PowerGuard/Consumption/${p}`),
      start: [null, { payload: { consumption: { ...START, current: { L1: -1, L2: -1, L3: -1 } } } }]
    },
    {
      name: 'single-phase EV charger on L2',
      config: { device: 'evcs', evcs_nrofphases: 1, evcs_phasesetting: 2, powerguard_consumption: true, outputs: 2 },
      paths: ['Active', 'Ac/Power', 'Ac/L2/Current'].map(p => `/PowerGuard/Consumption/${p}`),
      start: [null, { payload: { consumption: { ...START, current: { L2: -1 } } } }]
    },
    {
      name: 'EV charger with S2: PowerGuard after the S2 output',
      config: { device: 'evcs', enable_s2support: true, powerguard_consumption: true, outputs: 3 },
      paths: ['Active', 'Ac/Power', 'Ac/L1/Current'].map(p => `/PowerGuard/Consumption/${p}`),
      s2: true,
      start: [null, null, { payload: { consumption: { ...START, current: { L1: -1 } } } }]
    },
    {
      name: '3-phase PV inverter',
      config: { device: 'pvinverter', pvinverter_nrofphases: 3, powerguard_production: true, outputs: 2 },
      paths: ['Active', 'Ac/Power', 'Ac/L1/Current', 'Ac/L2/Current', 'Ac/L3/Current'].map(p => `/PowerGuard/Production/${p}`),
      start: [null, { payload: { production: { ...START, current: { L1: -1, L2: -1, L3: -1 } } } }]
    },
    { name: 'a direction the type does not declare', config: { device: 'evcs', powerguard_production: true, outputs: 2 }, paths: [] },
    { name: 'a type without PowerGuard', config: { device: 'grid', powerguard_consumption: true, outputs: 2 }, paths: [] },
    { name: 'a node saved without the PowerGuard output', config: { device: 'evcs', powerguard_consumption: true, outputs: 1 }, paths: [] },
    { name: 'a node with S2 saved without the PowerGuard output', config: { device: 'evcs', enable_s2support: true, powerguard_consumption: true, outputs: 2 }, paths: [], s2: true },
    { name: 'not ticked', config: { device: 'evcs', enable_s2support: true, outputs: 2 }, paths: [], s2: true }
  ])('$name: paths and start message', async ({ config, paths, start, s2 = false }) => {
    const node = await createNode(config)
    expect(dbusPaths()).toEqual(paths)
    expect('S2/0/Rm' in node.ifaceDesc.properties).toBe(s2)
    expect(node.send.mock.calls).toEqual(start ? [[start]] : [])
  })

  test('sends the state on the last output for every write, from PowerGuard or the flow', async () => {
    const node = await createNode({ device: 'evcs', evcs_nrofphases: 3, enable_s2support: true, powerguard_consumption: true, outputs: 3 })
    const lastSent = () => node.send.mock.calls.at(-1)[0]

    expect(setValue('/PowerGuard/Consumption/Ac/L2/Current', 'd', 16)).toBe(0)
    expect(lastSent()).toEqual([null, null, { payload: { consumption: { active: false, power: -1, current: { L1: -1, L2: 16, L3: -1 } } } }])

    setValue('/PowerGuard/Consumption/Active', 'i', 2)
    expect(lastSent()[2].payload.consumption.active).toBe(true)

    // PowerGuard repeats a limit that did not change
    node.send.mockClear()
    setValue('/PowerGuard/Consumption/Ac/L2/Current', 'd', 16)
    expect(node.send).toHaveBeenCalledTimes(1)

    node.send.mockClear()
    node.handlers.input({ payload: { '/PowerGuard/Consumption/Active': 0, '/PowerGuard/Consumption/Ac/Power': 7400 } }, null, jest.fn())
    expect(node.send.mock.calls.map(([outputs]) => outputs[2]).filter(Boolean)).toEqual([
      { payload: { consumption: { active: false, power: 7400, current: { L1: -1, L2: 16, L3: -1 } } } }
    ])

    node.send.mockClear()
    setValue('/Ac/Power', 'd', 1000)
    expect(node.send).not.toHaveBeenCalled()
  })

  test('starts inactive and without limits again after a reconnect to the GX, and says so', async () => {
    const node = await createNode({ device: 'evcs', powerguard_consumption: true, outputs: 2 })
    setValue('/PowerGuard/Consumption/Active', 'i', 1)
    setValue('/PowerGuard/Consumption/Ac/L1/Current', 'd', 16)

    node.send.mockClear()
    bus.connection.emit('end')
    await jest.advanceTimersByTimeAsync(1000)

    expect(node.send.mock.calls).toEqual([[[null, { payload: { consumption: { ...START, current: { L1: -1 } } } }]]])
  })
})
