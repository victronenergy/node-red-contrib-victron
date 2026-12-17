/* eslint-env jest */
const { addVictronInterfaces } = require('dbus-victron-virtual')
const { enablePowerGuardSupport, powerGuardPayload, refusedPowerGuardInput } = require('../src/nodes/victron-virtual/powerguard-support')

const BOTH = { powerguard_consumption: true, powerguard_production: true }

function enable (config, directions, phases = ['L1']) {
  const properties = Object.fromEntries(phases.map(phase => [`Ac/${phase}/Power`, { type: 'd' }]))
  const ifaceDesc = { name: 'com.victronenergy.evcharger.virtual_test', properties }
  const iface = { emit: jest.fn() }
  const paths = enablePowerGuardSupport({ config, directions, ifaceDesc, iface })
  return { ifaceDesc, iface, paths }
}

const powerGuardKeys = (ifaceDesc) => Object.keys(ifaceDesc.properties).filter(key => key.startsWith('PowerGuard/'))

describe('enablePowerGuardSupport', () => {
  test('adds a direction inactive and unlimited, with a current path per phase', () => {
    const { ifaceDesc, iface } = enable(BOTH, ['consumption'], ['L1', 'L2', 'L3'])

    expect(ifaceDesc.properties).toMatchObject({
      'PowerGuard/Consumption/Active': { type: 'i' },
      'PowerGuard/Consumption/Ac/Power': { type: 'd', min: -1 },
      'PowerGuard/Consumption/Ac/L1/Current': { type: 'd', min: -1 },
      'PowerGuard/Consumption/Ac/L2/Current': { type: 'd', min: -1 },
      'PowerGuard/Consumption/Ac/L3/Current': { type: 'd', min: -1 }
    })
    expect(iface).toMatchObject({
      'PowerGuard/Consumption/Active': 0,
      'PowerGuard/Consumption/Ac/Power': -1,
      'PowerGuard/Consumption/Ac/L1/Current': -1,
      'PowerGuard/Consumption/Ac/L2/Current': -1,
      'PowerGuard/Consumption/Ac/L3/Current': -1
    })
  })

  test.each([
    [BOTH, ['production'], ['L1'], ['PowerGuard/Production/Active', 'PowerGuard/Production/Ac/Power', 'PowerGuard/Production/Ac/L1/Current']],
    [{ powerguard_production: true }, ['consumption'], ['L1'], []],
    [{}, ['consumption', 'production'], ['L1'], []],
    [BOTH, undefined, ['L1'], []]
  ])('config %j on a device type declaring %j on phases %j adds %j', (config, directions, phases, expected) => {
    const { ifaceDesc } = enable(config, directions, phases)
    expect(powerGuardKeys(ifaceDesc)).toEqual(expected)
  })
})

// The flow may write the paths of an enabled direction, within the values PowerGuard would write.
describe('refusedPowerGuardInput', () => {
  const properties = { 'PowerGuard/Consumption/Active': { type: 'i', min: 0, max: 1 }, 'PowerGuard/Consumption/Ac/Power': { type: 'd', min: -1 } }

  test.each([
    [{ 'PowerGuard/Consumption/Active': 0 }, []],
    [{ '/PowerGuard/Consumption/Active': 1, '/Ac/Power': 100 }, []],
    [{ 'Ac/Power': 100 }, []],
    [{ 'PowerGuard/Consumption/Ac/Power': 5000 }, []],
    [{ '/PowerGuard/Consumption/Ac/Power': -1 }, []],
    [{ 'PowerGuard/Consumption/Ac/Power': -2 }, ['PowerGuard/Consumption/Ac/Power']],
    [{ 'PowerGuard/Consumption/Ac/Power': '5000' }, ['PowerGuard/Consumption/Ac/Power']],
    [{ 'PowerGuard/Consumption/Ac/Power': NaN }, ['PowerGuard/Consumption/Ac/Power']],
    [{ 'PowerGuard/Consumption/Ac/Power': Infinity }, ['PowerGuard/Consumption/Ac/Power']],
    [{ 'PowerGuard/Consumption/Active': 2 }, ['PowerGuard/Consumption/Active']],
    [{ 'PowerGuard/Consumption/Active': 0.5 }, ['PowerGuard/Consumption/Active']],
    [{ 'PowerGuard/Consumption/Active': true }, ['PowerGuard/Consumption/Active']],
    [{ 'PowerGuard/Consumption/Active': null }, ['PowerGuard/Consumption/Active']],
    [{ 'PowerGuard/Production/Active': 1, 'PowerGuard/Production/Ac/L1/Current': 16 }, ['PowerGuard/Production/Active', 'PowerGuard/Production/Ac/L1/Current']]
  ])('payload %j refuses %j', (payload, refused) => {
    expect(refusedPowerGuardInput(payload, properties)).toEqual(refused)
  })

  // libpowerguard: an INT32, 0 is inactive, anything else is active
  test.each([[2, []], [-1, []], [0.5, ['PowerGuard/Consumption/Active']], [2 ** 31, ['PowerGuard/Consumption/Active']]])('Active %d as declared by enablePowerGuardSupport refuses %j', (value, refused) => {
    const { ifaceDesc } = enable(BOTH, ['consumption'], ['L1'])
    expect(refusedPowerGuardInput({ 'PowerGuard/Consumption/Active': value }, ifaceDesc.properties)).toEqual(refused)
  })
})

describe('powerGuardPayload', () => {
  test('reports the enabled directions with the current values', () => {
    const { iface, paths } = enable(BOTH, ['consumption', 'production'], ['L1', 'L2', 'L3'])
    Object.assign(iface, {
      'PowerGuard/Consumption/Active': 1,
      'PowerGuard/Consumption/Ac/Power': 5000,
      'PowerGuard/Consumption/Ac/L1/Current': 16,
      'PowerGuard/Consumption/Ac/L3/Current': 10
    })

    expect(powerGuardPayload(paths, iface)).toEqual({
      consumption: { active: true, power: 5000, current: { L1: 16, L2: -1, L3: 10 } },
      production: { active: false, power: -1, current: { L1: -1, L2: -1, L3: -1 } }
    })
  })
})

describe('PowerGuard paths on D-Bus', () => {
  function exportPaths () {
    const fixtures = enable(BOTH, ['consumption'])
    const items = {}
    const bus = { exportInterface: (item, path) => { items[path] = item } }
    jest.spyOn(console, 'error').mockImplementation(() => {})
    const emitCallback = jest.fn()
    addVictronInterfaces(bus, fixtures.ifaceDesc, fixtures.iface, true, emitCallback)
    return { ...fixtures, items, emitCallback }
  }

  afterEach(() => { jest.restoreAllMocks() })

  // PowerGuard retries by writing a limit again; the flow must get it to apply it again.
  test('announces a write of an unchanged limit', () => {
    const { items, emitCallback } = exportPaths()

    expect(items['/PowerGuard/Consumption/Ac/Power'].SetValue([[{ type: 'd' }], [-1]])).toBe(0)

    expect(emitCallback).toHaveBeenCalledWith('ItemsChanged', [expect.arrayContaining(['/PowerGuard/Consumption/Ac/Power'])])
  })

  test('rejects a limit below -1 (no limit)', () => {
    const { iface, items } = exportPaths()

    expect(items['/PowerGuard/Consumption/Ac/L1/Current'].SetValue([[{ type: 'd' }], [-2]])).toBe(-1)

    expect(iface['PowerGuard/Consumption/Ac/L1/Current']).toBe(-1)
  })
})
