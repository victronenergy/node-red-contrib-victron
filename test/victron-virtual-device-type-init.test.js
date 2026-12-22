// test/victron-virtual-device-type-init.test.js
/* eslint-env jest */

const acload = require('../src/nodes/victron-virtual/device-type/acload')
const battery = require('../src/nodes/victron-virtual/device-type/battery')
const dcload = require('../src/nodes/victron-virtual/device-type/dcload')
const ev = require('../src/nodes/victron-virtual/device-type/ev')
const generator = require('../src/nodes/victron-virtual/device-type/generator')
const gps = require('../src/nodes/victron-virtual/device-type/gps')
const grid = require('../src/nodes/victron-virtual/device-type/grid')
const meteo = require('../src/nodes/victron-virtual/device-type/meteo')
const motordrive = require('../src/nodes/victron-virtual/device-type/motordrive')
const pulsemeter = require('../src/nodes/victron-virtual/device-type/pulsemeter')
const pvinverter = require('../src/nodes/victron-virtual/device-type/pvinverter')
const switchMod = require('../src/nodes/victron-virtual/device-type/switch')
const tank = require('../src/nodes/victron-virtual/device-type/tank')
const temperature = require('../src/nodes/victron-virtual/device-type/temperature')
const energymeter = require('../src/nodes/victron-virtual/device-type/energymeter')

function makeFixtures () {
  return {
    ifaceDesc: { properties: {} },
    iface: {},
    node: { error: jest.fn(), warn: jest.fn() }
  }
}

// ---------------------------------------------------------------------------
// acload
// ---------------------------------------------------------------------------

describe('acload', () => {
  describe('initialize', () => {
    test('adds L1 phase properties for 1-phase', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = acload.initialize({ acload_nrofphases: 1, enable_s2support: true }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Current']).toBeUndefined()
      expect(result).toBe('Virtual 1-phase AC load')
    })

    test('adds L1-L3 phase properties for 3-phase', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 3 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L3/Current']).toBeDefined()
    })

    test('labels single-phase properties with the configured PhaseSetting', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 1, acload_phasesetting: 3, enable_s2support: true }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L3/Current']).toBeDefined()
      expect(iface['Ac/L3/Current']).toBe(0)
      expect(iface.PhaseSetting).toBe(3)
    })

    test('defaults PhaseSetting to 1 (L1) when not set', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 1, enable_s2support: true }, ifaceDesc, iface, node)
      expect(iface.PhaseSetting).toBe(1)
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
    })

    test('does not add PhaseSetting for multi-phase configs, and phases are labeled L1-L3 in order', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 3, acload_phasesetting: 2, enable_s2support: true }, ifaceDesc, iface, node)
      expect(iface.PhaseSetting).toBeUndefined()
      expect(ifaceDesc.properties.PhaseSetting).toBeUndefined()
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L3/Current']).toBeDefined()
    })

    test('static properties declare IsGenericEnergyMeter as 1 by default (generic energy meter)', () => {
      expect(acload.properties({}).IsGenericEnergyMeter.value).toBe(1)
    })

    test('static properties declare IsGenericEnergyMeter as 0 when S2 support is enabled', () => {
      expect(acload.properties({ enable_s2support: true }).IsGenericEnergyMeter.value).toBe(0)
    })

    test('sets Position from config', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 1, acload_position: 1, enable_s2support: true }, ifaceDesc, iface, node)
      expect(iface.Position).toBe(1)
    })

    test('defaults Position to 0 when not set', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 1, enable_s2support: true }, ifaceDesc, iface, node)
      expect(iface.Position).toBe(0)
    })

    test('sets default values when enabled', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 1, default_values: true }, ifaceDesc, iface, node)
      expect(iface['Ac/Power']).toBe(0)
      expect(iface['Ac/Energy/Forward']).toBe(0)
      expect(iface['Ac/Energy/Reverse']).toBe(0)
      expect(iface['Ac/PowerFactor']).toBe(0)
    })

    test('does not set default values when disabled', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 1, default_values: false }, ifaceDesc, iface, node)
      expect(iface['Ac/Power']).toBeUndefined()
    })

    test('energy properties in static properties have persist set', () => {
      expect(acload.properties({})['Ac/Energy/Forward'].persist).toBeDefined()
      expect(acload.properties({})['Ac/Energy/Reverse'].persist).toBeDefined()
    })

    test('phase energy properties added by initialize have persist set', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 2 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Energy/Forward'].persist).toBeDefined()
      expect(ifaceDesc.properties['Ac/L1/Energy/Reverse'].persist).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Energy/Forward'].persist).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Energy/Reverse'].persist).toBeDefined()
    })
  })

  describe('S2 support', () => {
    test('sets __enableS2 and __s2PowerMeasurementProps when enabled', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 1, enable_s2support: true }, ifaceDesc, iface, node)
      expect(ifaceDesc.__enableS2).toBe(true)
      expect(ifaceDesc.__s2PowerMeasurementProps).toEqual({
        'Ac/Power': 'ELECTRIC.POWER.3_PHASE_SYMMETRIC'
      })
    })

    test('uses 3_PHASE_SYMMETRIC props when s2_measurement_type is absent', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 3, enable_s2support: true }, ifaceDesc, iface, node)
      expect(ifaceDesc.__s2PowerMeasurementProps).toEqual({
        'Ac/Power': 'ELECTRIC.POWER.3_PHASE_SYMMETRIC'
      })
    })

    test('uses per-phase props when s2_measurement_type is L1_L2_L3', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 3, enable_s2support: true, s2_measurement_type: 'L1_L2_L3' }, ifaceDesc, iface, node)
      expect(ifaceDesc.__s2PowerMeasurementProps).toEqual({
        'Ac/L1/Power': 'ELECTRIC.POWER.L1',
        'Ac/L2/Power': 'ELECTRIC.POWER.L2',
        'Ac/L3/Power': 'ELECTRIC.POWER.L3'
      })
    })

    test.each([
      ['L1', { 'Ac/L1/Power': 'ELECTRIC.POWER.L1' }],
      ['L2', { 'Ac/L2/Power': 'ELECTRIC.POWER.L2' }],
      ['L3', { 'Ac/L3/Power': 'ELECTRIC.POWER.L3' }]
    ])('uses single-phase props when s2_measurement_type is %s', (type, expected) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 1, enable_s2support: true, s2_measurement_type: type }, ifaceDesc, iface, node)
      expect(ifaceDesc.__s2PowerMeasurementProps).toEqual(expected)
    })

    test('sets __s2Handlers with all four methods when enabled', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 1, enable_s2support: true }, ifaceDesc, iface, node)
      expect(typeof ifaceDesc.__s2Handlers.Connect).toBe('function')
      expect(typeof ifaceDesc.__s2Handlers.Disconnect).toBe('function')
      expect(typeof ifaceDesc.__s2Handlers.Message).toBe('function')
      expect(typeof ifaceDesc.__s2Handlers.KeepAlive).toBe('function')
    })

    test('does not set S2 properties when disabled', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 1, enable_s2support: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.__enableS2).toBeUndefined()
      expect(ifaceDesc.__s2PowerMeasurementProps).toBeUndefined()
      expect(ifaceDesc.__s2Handlers).toBeUndefined()
    })

    test('Connect handler resets power measurement state, updates S2 rm, and sends command on port 2', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      node.send = jest.fn()
      node.setValuesLocally = jest.fn()
      node._s2PowerMeasurementActive = true
      node._s2PowerMeasurementCemId = 'old-cem'
      acload.initialize({ acload_nrofphases: 1, enable_s2support: true }, ifaceDesc, iface, node)
      ifaceDesc.__s2Handlers.Connect('cem-1', 30)
      expect(node._s2PowerMeasurementActive).toBe(false)
      expect(node._s2PowerMeasurementCemId).toBeNull()
      expect(node.setValuesLocally).toHaveBeenCalledWith({ 'S2/0/Rm': 'CEM: cem-1' })
      expect(node.send).toHaveBeenCalledWith([null, {
        payload: { command: 'Connect', cemId: 'cem-1', keepAliveInterval: 30 }
      }])
    })

    test('Disconnect handler resets power measurement state, clears S2 active/rm, and sends command on port 2', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      node.send = jest.fn()
      node.setValuesLocally = jest.fn()
      node._s2PowerMeasurementActive = true
      node._s2PowerMeasurementCemId = 'cem-1'
      acload.initialize({ acload_nrofphases: 1, enable_s2support: true }, ifaceDesc, iface, node)
      ifaceDesc.__s2Handlers.Disconnect('cem-1')
      expect(node._s2PowerMeasurementActive).toBe(false)
      expect(node._s2PowerMeasurementCemId).toBeNull()
      expect(node.setValuesLocally).toHaveBeenCalledWith({ 'S2/0/Active': 0, 'S2/0/Rm': '' })
      expect(node.send).toHaveBeenCalledWith([null, {
        payload: { command: 'Disconnect', cemId: 'cem-1' }
      }])
    })
  })

  describe('format', () => {
    test.each([
      [0, 'AC output'],
      [1, 'AC input'],
      [99, 'unknown']
    ])('Position %i -> %s', (v, expected) => {
      expect(acload.properties({ enable_s2support: true }).Position.format(v)).toBe(expected)
    })
  })
})

// ---------------------------------------------------------------------------
// battery
// ---------------------------------------------------------------------------

describe('battery', () => {
  describe('initialize', () => {
    test('sets Capacity from config', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      battery.initialize({ battery_capacity: 100 }, ifaceDesc, iface, node)
      expect(iface.Capacity).toBe(100)
    })

    test('ignores non-numeric battery_capacity', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      battery.initialize({ battery_capacity: 'invalid' }, ifaceDesc, iface, node)
      expect(iface.Capacity).toBeUndefined()
    })

    test('uses 12V preset', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      battery.initialize({ default_values: true, battery_voltage_preset: '12' }, ifaceDesc, iface, node)
      expect(iface['Dc/0/Voltage']).toBe(12)
    })

    test('uses 48V preset', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      battery.initialize({ default_values: true, battery_voltage_preset: '48' }, ifaceDesc, iface, node)
      expect(iface['Dc/0/Voltage']).toBe(48)
    })

    test('uses custom voltage', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      battery.initialize({ default_values: true, battery_voltage_preset: 'custom', battery_voltage_custom: 36 }, ifaceDesc, iface, node)
      expect(iface['Dc/0/Voltage']).toBe(36)
    })

    test('falls back to 24V when custom voltage is empty', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      battery.initialize({ default_values: true, battery_voltage_preset: 'custom', battery_voltage_custom: '' }, ifaceDesc, iface, node)
      expect(iface['Dc/0/Voltage']).toBe(24)
    })

    test('falls back to 24V for unknown preset', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      battery.initialize({ default_values: true, battery_voltage_preset: 'unknown' }, ifaceDesc, iface, node)
      expect(iface['Dc/0/Voltage']).toBe(24)
    })

    test('removes temperature properties when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Dc/0/Temperature'] = {}
      iface['Dc/0/Temperature'] = 25
      battery.initialize({ include_battery_temperature: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Dc/0/Temperature']).toBeUndefined()
      expect(iface['Dc/0/Temperature']).toBeUndefined()
    })

    test('keeps temperature properties when included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Dc/0/Temperature'] = {}
      iface['Dc/0/Temperature'] = 25
      battery.initialize({ include_battery_temperature: true }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Dc/0/Temperature']).toBeDefined()
    })

    test('returns capacity in status text', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = battery.initialize({ battery_capacity: 25 }, ifaceDesc, iface, node)
      expect(result).toBe('Virtual 25Ah battery')
    })
  })
})

// ---------------------------------------------------------------------------
// dcload
// ---------------------------------------------------------------------------

describe('dcload', () => {
  describe('properties', () => {
    test('has required DC paths', () => {
      expect(dcload.properties['Dc/0/Current']).toBeDefined()
      expect(dcload.properties['Dc/0/Power']).toBeDefined()
      expect(dcload.properties['Dc/0/Voltage']).toBeDefined()
    })

    test('Settings/MonitorMode has value 1', () => {
      expect(dcload.properties['Settings/MonitorMode'].value).toBe(1)
    })

    test('DC paths have immediate: true', () => {
      expect(dcload.properties['Dc/0/Current'].immediate).toBe(true)
      expect(dcload.properties['Dc/0/Power'].immediate).toBe(true)
      expect(dcload.properties['Dc/0/Voltage'].immediate).toBe(true)
    })
  })

  describe('initialize', () => {
    test('sets default values when enabled', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      dcload.initialize({ default_values: true }, ifaceDesc, iface, node)
      expect(iface['Dc/0/Current']).toBe(0)
      expect(iface['Dc/0/Power']).toBe(0)
      expect(iface['Dc/0/Voltage']).toBe(0)
    })

    test('does not set default values when disabled', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      dcload.initialize({ default_values: false }, ifaceDesc, iface, node)
      expect(iface['Dc/0/Current']).toBeUndefined()
    })

    test('returns label string', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = dcload.initialize({}, ifaceDesc, iface, node)
      expect(result).toBe('Virtual DC load')
    })
  })
})

// ---------------------------------------------------------------------------
// ev
// ---------------------------------------------------------------------------

describe('ev', () => {
  describe('initialize', () => {
    test('returns "Virtual EV"', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = ev.initialize({}, ifaceDesc, iface, node)
      expect(result).toBe('Virtual EV')
    })

    test('sets VIN from config', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize({ ev_vin: 'KNAC381B5S5628089' }, ifaceDesc, iface, node)
      expect(iface.VIN).toBe('KNAC381B5S5628089')
    })

    test('does not set VIN when not provided', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize({}, ifaceDesc, iface, node)
      expect(iface.VIN).toBeUndefined()
    })

    test.each([
      ['in lower case', 'knac381b5s5628089'],
      ['with surrounding spaces', ' KNAC381B5S5628089 ']
    ])('publishes a VIN %s in upper case without spaces', (_desc, vin) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize({ ev_vin: vin }, ifaceDesc, iface, node)
      expect(iface.VIN).toBe('KNAC381B5S5628089')
      expect(node.warn).not.toHaveBeenCalled()
    })

    test('treats a VIN of only spaces as not provided', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize({ ev_vin: '   ' }, ifaceDesc, iface, node)
      expect(iface.VIN).toBeUndefined()
      expect(node.warn).not.toHaveBeenCalled()
    })

    test.each([
      ['a dot', '528.210008189463'],
      ['16 characters', 'KNAC381B5S562808'],
      ['18 characters', 'KNAC381B5S56280899'],
      ['the letter O', 'KNAC381B5S56280O9'],
      ['a space inside', 'KNAC381B 5S5628089']
    ])('does not set a VIN with %s and warns', (_desc, vin) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize({ ev_vin: vin }, ifaceDesc, iface, node)
      expect(iface.VIN).toBeUndefined()
      expect(node.warn).toHaveBeenCalledWith(expect.stringContaining(vin))
    })

    test('sets Brand from config', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize({ ev_brand: 'tesla' }, ifaceDesc, iface, node)
      expect(iface.Brand).toBe('tesla')
    })

    test('keeps a free-text Brand as entered', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize({ ev_brand: 'Lynk & Co' }, ifaceDesc, iface, node)
      expect(iface.Brand).toBe('Lynk & Co')
    })

    test('trims whitespace around Brand', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize({ ev_brand: '  kia ' }, ifaceDesc, iface, node)
      expect(iface.Brand).toBe('kia')
    })

    test.each([
      ['absent (legacy node)', {}],
      ['empty', { ev_brand: '' }],
      ['whitespace only', { ev_brand: '   ' }]
    ])('defaults Brand to "unknown" when %s', (_desc, config) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize(config, ifaceDesc, iface, node)
      expect(iface.Brand).toBe('unknown')
    })

    test('sets BatteryCapacity from config', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize({ ev_battery_capacity: 60 }, ifaceDesc, iface, node)
      expect(iface.BatteryCapacity).toBe(60)
    })

    test('ignores empty BatteryCapacity', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize({ ev_battery_capacity: '' }, ifaceDesc, iface, node)
      expect(iface.BatteryCapacity).toBeUndefined()
    })

    test('ignores non-numeric BatteryCapacity', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ev.initialize({ ev_battery_capacity: 'invalid' }, ifaceDesc, iface, node)
      expect(iface.BatteryCapacity).toBeUndefined()
    })
  })

  describe('format', () => {
    const evProps = ev.properties({})

    test('Ac/Power formats watts', () => {
      expect(evProps['Ac/Power'].format(8000)).toBe('8000W')
      expect(evProps['Ac/Power'].format(null)).toBe('')
    })

    test('Soc formats percentage', () => {
      expect(evProps.Soc.format(70)).toBe('70%')
      expect(evProps.Soc.format(null)).toBe('')
    })

    test('TargetSoc formats percentage', () => {
      expect(evProps.TargetSoc.format(80)).toBe('80%')
      expect(evProps.TargetSoc.format(null)).toBe('')
    })

    const chargingStateFmt = evProps.ChargingState.format
    test.each([
      [0, 'Not charging'],
      [1, 'Low power mode'],
      [3, 'Charging'],
      [244, 'Sustain'],
      [245, 'Wake up'],
      [250, 'Blocked'],
      [255, 'Unavailable'],
      [256, 'Discharging'],
      [259, 'Scheduled charging'],
      [2, 'unknown'],
      [99, 'unknown']
    ])('ChargingState %i -> %s', (v, expected) => {
      expect(chargingStateFmt(v)).toBe(expected)
    })

    test('BatteryCapacity formats kWh', () => {
      expect(evProps.BatteryCapacity.format(60)).toBe('60kWh')
      expect(evProps.BatteryCapacity.format(null)).toBe('')
    })

    test('Odometer formats km', () => {
      expect(evProps.Odometer.format(21989)).toBe('21989km')
      expect(evProps.Odometer.format(null)).toBe('')
    })

    test('RangeToGo formats km', () => {
      expect(evProps.RangeToGo.format(266)).toBe('266km')
      expect(evProps.RangeToGo.format(null)).toBe('')
    })

    test('Position/Latitude formats degrees', () => {
      expect(evProps['Position/Latitude'].format(52.123456)).toBe('52.123456°')
      expect(evProps['Position/Latitude'].format(null)).toBe('')
    })

    test('Position/Longitude formats degrees', () => {
      expect(evProps['Position/Longitude'].format(4.654321)).toBe('4.654321°')
      expect(evProps['Position/Longitude'].format(null)).toBe('')
    })

    const atSiteFmt = evProps.AtSite.format
    test.each([
      [0, 'No'],
      [1, 'Yes'],
      [99, 'unknown']
    ])('AtSite %i -> %s', (v, expected) => {
      expect(atSiteFmt(v)).toBe(expected)
    })

    test('LastUpdated/EvContact formats null as empty string', () => {
      expect(evProps['LastUpdated/EvContact'].format(null)).toBe('')
    })

    test('LastUpdated/EvContact formats unix timestamp as date string', () => {
      // 2025-01-15 12:00:00 UTC
      const result = evProps['LastUpdated/EvContact'].format(1736942400)
      expect(result).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    })

    test('Alarms/StarterBatteryLow returns value as-is', () => {
      expect(evProps['Alarms/StarterBatteryLow'].format(0)).toBe(0)
      expect(evProps['Alarms/StarterBatteryLow'].format(1)).toBe(1)
    })

    test('Connected returns value as-is', () => {
      expect(evProps.Connected.format(1)).toBe(1)
      expect(evProps.Connected.format(0)).toBe(0)
    })
  })
})

// ---------------------------------------------------------------------------
// generator
// ---------------------------------------------------------------------------

describe('generator', () => {
  describe('productType', () => {
    it('returns genset/dcgenset outside grid meter only mode', () => {
      expect(generator.productType({ generator_type: 'ac' })).toBe('genset')
      expect(generator.productType({ generator_type: 'dc' })).toBe('dcgenset')
    })

    it('returns grid for AC in grid meter only mode', () => {
      expect(generator.productType({ generator_type: 'ac', generator_grid_meter_only: true })).toBe('grid')
    })

    it('ignores generator_grid_meter_only for DC', () => {
      expect(generator.productType({ generator_type: 'dc', generator_grid_meter_only: true })).toBe('dcgenset')
    })
  })

  describe('property formats', () => {
    const genset = generator.properties.genset({})
    const dcgenset = generator.properties.dcgenset

    test.each([['genset', genset], ['dcgenset', dcgenset]])('%s formats oil pressure in kPa', (_, props) => {
      expect(props['Engine/OilPressure'].format(350.25)).toBe('350.3kPa')
      expect(props['Engine/OilPressure'].format(null)).toBe('')
    })

    test.each([['genset', genset], ['dcgenset', dcgenset]])('%s formats operating hours in seconds', (_, props) => {
      expect(props['Engine/OperatingHours'].format(3600)).toBe('3600s')
      expect(props['Engine/OperatingHours'].format(null)).toBe('')
    })
  })

  describe('initialize', () => {
    test('AC 1-phase adds L1 properties and sets NrOfPhases', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      acload.initialize({ acload_nrofphases: 1 }, ifaceDesc, iface, node)
      const { ifaceDesc: gIfaceDesc, iface: gIface, node: gNode } = makeFixtures()
      generator.initialize({ generator_type: 'ac', generator_nrofphases: 1 }, gIfaceDesc, gIface, gNode)
      expect(gIfaceDesc.properties['Ac/L1/Current']).toBeDefined()
      expect(gIfaceDesc.properties['Ac/L2/Current']).toBeUndefined()
      expect(gIface.NrOfPhases).toBe(1)
    })

    test('AC 3-phase adds L1-L3 properties', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      generator.initialize({ generator_type: 'ac', generator_nrofphases: 3 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L3/Current']).toBeDefined()
    })

    test('DC generator does not add AC phase properties', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      generator.initialize({ generator_type: 'dc' }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeUndefined()
    })

    test('removes OperatingHours when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Engine/OperatingHours'] = {}
      iface['Engine/OperatingHours'] = 0
      generator.initialize({ generator_type: 'ac', include_engine_hours: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Engine/OperatingHours']).toBeUndefined()
    })

    test('keeps OperatingHours when included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Engine/OperatingHours'] = {}
      generator.initialize({ generator_type: 'ac', include_engine_hours: true }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Engine/OperatingHours']).toBeDefined()
    })

    test('removes StarterVoltage and related alarms when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties.StarterVoltage = {}
      ifaceDesc.properties['Alarms/LowStarterVoltage'] = {}
      ifaceDesc.properties['Alarms/HighStarterVoltage'] = {}
      generator.initialize({ generator_type: 'ac', include_starter_voltage: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties.StarterVoltage).toBeUndefined()
      expect(ifaceDesc.properties['Alarms/LowStarterVoltage']).toBeUndefined()
      expect(ifaceDesc.properties['Alarms/HighStarterVoltage']).toBeUndefined()
    })

    test('removes History/EnergyOut for DC when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['History/EnergyOut'] = {}
      iface['History/EnergyOut'] = 0
      generator.initialize({ generator_type: 'dc', include_history_energy: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['History/EnergyOut']).toBeUndefined()
    })

    test('sets DC default values', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      generator.initialize({ generator_type: 'dc', default_values: true, include_history_energy: true }, ifaceDesc, iface, node)
      expect(iface['Dc/0/Current']).toBe(0)
      expect(iface['Dc/0/Voltage']).toBe(48)
      expect(iface['History/EnergyOut']).toBe(0)
    })

    test('sets AC default values', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      generator.initialize({ generator_type: 'ac', generator_nrofphases: 1, default_values: true, include_engine_hours: true, include_starter_voltage: true }, ifaceDesc, iface, node)
      expect(iface['Ac/Power']).toBe(0)
      expect(iface['Engine/OperatingHours']).toBe(0)
      expect(iface.StarterVoltage).toBe(12)
    })

    test('returns AC generator label', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = generator.initialize({ generator_type: 'ac', generator_nrofphases: 1 }, ifaceDesc, iface, node)
      expect(result).toBe('Virtual 1-phase AC generator')
    })

    test('returns DC generator label', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = generator.initialize({ generator_type: 'dc' }, ifaceDesc, iface, node)
      expect(result).toBe('Virtual DC generator')
    })

    test('genset Ac/Energy/Forward has persist set', () => {
      expect(generator.properties.genset({})['Ac/Energy/Forward'].persist).toBeDefined()
    })

    test('dcgenset History/EnergyOut has persist set', () => {
      expect(generator.properties.dcgenset['History/EnergyOut'].persist).toBeDefined()
    })
  })

  describe('format', () => {
    const fmt = generator.properties.genset({}).StatusCode.format
    test.each([
      [0, 'Standby'],
      [8, 'Running'],
      [9, 'Cooldown'],
      [11, 'Error'],
      [99, 'unknown']
    ])('StatusCode %i → %s', (v, expected) => {
      expect(fmt(v)).toBe(expected)
    })

    test('dcgenset State: 0→Stopped, 1→Running, unknown→unknown', () => {
      const stateFmt = generator.properties.dcgenset.State.format
      expect(stateFmt(0)).toBe('Stopped')
      expect(stateFmt(1)).toBe('Running')
      expect(stateFmt(99)).toBe('unknown')
    })
  })

  describe('grid meter only mode (AC only)', () => {
    test('getServiceType still returns genset for AC when enabled', () => {
      expect(generator.getServiceType({ generator_type: 'ac', generator_grid_meter_only: true })).toBe('genset')
    })

    test('getServiceType returns genset for AC when disabled', () => {
      expect(generator.getServiceType({ generator_type: 'ac', generator_grid_meter_only: false })).toBe('genset')
    })

    test('getServiceType ignores generator_grid_meter_only for DC', () => {
      expect(generator.getServiceType({ generator_type: 'dc', generator_grid_meter_only: true })).toBe('dcgenset')
    })

    test('genset properties omit Position and engine/alarm data when enabled', () => {
      const props = generator.properties.genset({ generator_grid_meter_only: true })
      expect(props.Position).toBeUndefined()
      expect(props['Engine/OperatingHours']).toBeUndefined()
      expect(props['Ac/Power']).toBeDefined()
    })

    test('IsGenericEnergyMeter is 1 for genset grid meter only, 0 for full genset/dcgenset', () => {
      expect(generator.properties.genset({ generator_grid_meter_only: true }).IsGenericEnergyMeter.value).toBe(1)
      expect(generator.properties.genset({ generator_grid_meter_only: false }).IsGenericEnergyMeter.value).toBe(0)
      expect(generator.properties.dcgenset.IsGenericEnergyMeter.value).toBe(0)
    })

    test('initialize returns grid meter mode label and skips engine/alarm setup', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = generator.initialize({ generator_type: 'ac', generator_nrofphases: 3, generator_grid_meter_only: true }, ifaceDesc, iface, node)
      expect(result).toBe('Virtual 3-phase AC generator (grid meter mode)')
      expect(ifaceDesc.properties['Engine/OperatingHours']).toBeUndefined()
      expect(ifaceDesc.properties['Ac/L1/Power']).toBeDefined()
    })
  })
})

// ---------------------------------------------------------------------------
// gps
// ---------------------------------------------------------------------------

describe('gps', () => {
  test('initialize is a no-op and returns undefined', () => {
    const { ifaceDesc, iface, node } = makeFixtures()
    const result = gps.initialize({}, ifaceDesc, iface, node)
    expect(result).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// grid
// ---------------------------------------------------------------------------

describe('grid', () => {
  describe('initialize', () => {
    test('1-phase adds L1 properties and sets NrOfPhases=1', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = grid.initialize({ grid_nrofphases: 1 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Current']).toBeUndefined()
      expect(iface.NrOfPhases).toBe(1)
      expect(result).toBe('Virtual 1-phase grid meter')
    })

    test('3-phase adds L1-L3 properties', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      grid.initialize({ grid_nrofphases: 3 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L3/Current']).toBeDefined()
    })

    test('sets default values when enabled', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      grid.initialize({ grid_nrofphases: 1, default_values: true }, ifaceDesc, iface, node)
      expect(iface['Ac/Power']).toBe(0)
      expect(iface['Ac/Frequency']).toBe(50)
      expect(iface['Ac/N/Current']).toBe(0)
    })

    test('static energy properties have persist set', () => {
      expect(grid.properties['Ac/Energy/Forward'].persist).toBeDefined()
      expect(grid.properties['Ac/Energy/Reverse'].persist).toBeDefined()
    })

    test('phase energy properties added by initialize have persist set', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      grid.initialize({ grid_nrofphases: 2 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Energy/Forward'].persist).toBeDefined()
      expect(ifaceDesc.properties['Ac/L1/Energy/Reverse'].persist).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Energy/Forward'].persist).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Energy/Reverse'].persist).toBeDefined()
    })
  })
})

// ---------------------------------------------------------------------------
// meteo
// ---------------------------------------------------------------------------

describe('meteo', () => {
  describe('initialize', () => {
    test('sets Irradiance and WindSpeed to 0 with default_values', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      meteo.initialize({ default_values: true }, ifaceDesc, iface, node)
      expect(iface.Irradiance).toBe(0)
      expect(iface.WindSpeed).toBe(0)
    })

    test('does not set values without default_values', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      meteo.initialize({ default_values: false }, ifaceDesc, iface, node)
      expect(iface.Irradiance).toBeUndefined()
    })

    test('returns undefined', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      expect(meteo.initialize({}, ifaceDesc, iface, node)).toBeUndefined()
    })
  })
})

// ---------------------------------------------------------------------------
// motordrive
// ---------------------------------------------------------------------------

describe('motordrive', () => {
  describe('productType', () => {
    it('does not export productType so the library resolves it from the service name', () => {
      expect(motordrive.productType).toBeUndefined()
    })
  })

  describe('initialize', () => {
    test('removes Motor/Temperature when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Motor/Temperature'] = {}
      iface['Motor/Temperature'] = null
      motordrive.initialize({ include_motor_temp: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Motor/Temperature']).toBeUndefined()
      expect(iface['Motor/Temperature']).toBeUndefined()
    })

    test('removes Controller/Temperature when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Controller/Temperature'] = {}
      motordrive.initialize({ include_controller_temp: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Controller/Temperature']).toBeUndefined()
    })

    test('removes Coolant/Temperature when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Coolant/Temperature'] = {}
      motordrive.initialize({ include_coolant_temp: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Coolant/Temperature']).toBeUndefined()
    })

    test('removes Motor/RPM when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Motor/RPM'] = {}
      motordrive.initialize({ include_motor_rpm: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Motor/RPM']).toBeUndefined()
    })

    test('removes Motor/Direction when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Motor/Direction'] = {}
      motordrive.initialize({ include_motor_direction: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Motor/Direction']).toBeUndefined()
    })

    test.each([
      [false, false],
      [undefined, false], // node saved before the option existed
      [true, true]
    ])('include_motor_torque %s -> Motor/Torque kept: %s', (include, kept) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Motor/Torque'] = {}
      motordrive.initialize({ include_motor_torque: include }, ifaceDesc, iface, node)
      expect('Motor/Torque' in ifaceDesc.properties).toBe(kept)
    })

    test('sets default values including optional fields when enabled', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      motordrive.initialize({
        default_values: true,
        include_motor_temp: true,
        include_controller_temp: true,
        include_coolant_temp: true,
        include_motor_rpm: true,
        include_motor_direction: true,
        include_motor_torque: true
      }, ifaceDesc, iface, node)
      expect(iface['Dc/0/Voltage']).toBe(48)
      expect(iface['Motor/Temperature']).toBe(30)
      expect(iface['Controller/Temperature']).toBe(35)
      expect(iface['Coolant/Temperature']).toBe(40)
      expect(iface['Motor/RPM']).toBe(0)
      expect(iface['Motor/Direction']).toBe(0)
      expect(iface['Motor/Torque']).toBe(0)
    })

    test.each([
      [{ include_motor_rpm: false, include_motor_direction: false }, 'Virtual E-drive'],
      [{ include_motor_rpm: true, include_motor_direction: false }, 'Virtual E-drive with RPM'],
      [{ include_motor_rpm: false, include_motor_direction: true }, 'Virtual E-drive with direction'],
      [{ include_motor_rpm: true, include_motor_direction: true }, 'Virtual E-drive with RPM and direction']
    ])('returns correct status text for rpm/direction config', (config, expected) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      expect(motordrive.initialize(config, ifaceDesc, iface, node)).toBe(expected)
    })
  })

  describe('format', () => {
    const fmt = motordrive.properties['Motor/Direction'].format
    test.each([
      [0, 'Neutral'],
      [1, 'Reverse'],
      [2, 'Forward'],
      [99, 'unknown']
    ])('Motor/Direction %i → %s', (v, expected) => {
      expect(fmt(v)).toBe(expected)
    })

    test('Motor/Torque is shown in Nm', () => {
      const fmt = motordrive.properties['Motor/Torque'].format
      expect(fmt(12.34)).toBe('12.3Nm')
      expect(fmt(null)).toBe('')
    })
  })
})

// ---------------------------------------------------------------------------
// pulsemeter
// ---------------------------------------------------------------------------

describe('pulsemeter', () => {
  describe('initialize', () => {
    test('returns status text', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = pulsemeter.initialize({}, ifaceDesc, iface, node)
      expect(result).toBe('Virtual pulse meter')
    })

    test('does not modify ifaceDesc or iface', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      pulsemeter.initialize({}, ifaceDesc, iface, node)
      expect(Object.keys(ifaceDesc.properties)).toHaveLength(0)
      expect(Object.keys(iface)).toHaveLength(0)
    })
  })

  describe('format', () => {
    const countFmt = pulsemeter.properties.Count.format
    const aggregateFmt = pulsemeter.properties.Aggregate.format

    test.each([
      [0, '0'],
      [1000, '1000'],
      [null, '']
    ])('Count %s -> %s', (v, expected) => {
      expect(countFmt(v)).toBe(expected)
    })

    test.each([
      [1.0, '1.000m³'],
      [0.5, '0.500m³'],
      [1234.5678, '1234.568m³'],
      [null, '']
    ])('Aggregate %s -> %s', (v, expected) => {
      expect(aggregateFmt(v)).toBe(expected)
    })
  })
})

// ---------------------------------------------------------------------------
// pvinverter
// ---------------------------------------------------------------------------

describe('pvinverter', () => {
  describe('initialize', () => {
    test('sets Position from config', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      pvinverter.initialize({ position: 2, pvinverter_nrofphases: 1 }, ifaceDesc, iface, node)
      expect(iface.Position).toBe(2)
    })

    test('defaults Position to 0 when not set', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      pvinverter.initialize({ pvinverter_nrofphases: 1 }, ifaceDesc, iface, node)
      expect(iface.Position).toBe(0)
    })

    test('1-phase adds L1 phase properties', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      pvinverter.initialize({ pvinverter_nrofphases: 1 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Current']).toBeUndefined()
    })

    test('3-phase adds L1-L3 phase properties', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      pvinverter.initialize({ pvinverter_nrofphases: 3 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L3/Current']).toBeDefined()
    })

    test('sets default values when enabled', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      pvinverter.initialize({ pvinverter_nrofphases: 1, default_values: true }, ifaceDesc, iface, node)
      expect(iface['Ac/Power']).toBe(0)
      expect(iface['Ac/MaxPower']).toBe(1000)
      expect(iface.StatusCode).toBe(0)
    })

    test('returns phase count in status text', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = pvinverter.initialize({ pvinverter_nrofphases: 3 }, ifaceDesc, iface, node)
      expect(result).toBe('Virtual 3-phase pvinverter')
    })

    test('sets persist on Ac/Energy/Forward regardless of pvinverter_auto_energy', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Ac/Energy/Forward'] = { type: 'd' }
      pvinverter.initialize({ pvinverter_nrofphases: 1, pvinverter_auto_energy: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/Energy/Forward'].persist).toBeDefined()
    })

    test('sets persist on Ac/Energy/Forward when pvinverter_auto_energy is absent (existing flow migration)', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties['Ac/Energy/Forward'] = { type: 'd' }
      pvinverter.initialize({ pvinverter_nrofphases: 1 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/Energy/Forward'].persist).toBeDefined()
    })

    test('sets persist on per-phase Ac/L1/Energy/Forward regardless of pvinverter_auto_energy', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      pvinverter.initialize({ pvinverter_nrofphases: 1, pvinverter_auto_energy: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Energy/Forward'].persist).toBeDefined()
    })
  })

  describe('format', () => {
    test.each([
      [0, 'AC input 1'],
      [1, 'AC output'],
      [2, 'AC input 2'],
      [99, 'unknown']
    ])('Position %i → %s', (v, expected) => {
      expect(pvinverter.properties.Position.format(v)).toBe(expected)
    })

    test.each([
      [7, 'Running'],
      [8, 'Standby'],
      [10, 'Error'],
      [99, 'unknown']
    ])('StatusCode %i → %s', (v, expected) => {
      expect(pvinverter.properties.StatusCode.format(v)).toBe(expected)
    })
  })
})

// ---------------------------------------------------------------------------
// switch
// ---------------------------------------------------------------------------

describe('switch', () => {
  test('initialize runs without error', () => {
    const { ifaceDesc, iface, node } = makeFixtures()
    expect(() => switchMod.initialize({ switch_1_type: 1 }, ifaceDesc, iface, node)).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// tank
// ---------------------------------------------------------------------------

describe('tank', () => {
  describe('initialize', () => {
    test('sets FluidType from config', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      tank.initialize({ fluid_type: 7 }, ifaceDesc, iface, node)
      expect(iface.FluidType).toBe(7)
    })

    test('includes BatteryVoltage with custom value when enabled', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties.BatteryVoltage = {}
      tank.initialize({ include_tank_battery: true, tank_battery_voltage: 3.7 }, ifaceDesc, iface, node)
      expect(iface.BatteryVoltage).toBe(3.7)
    })

    test('removes BatteryVoltage when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties.BatteryVoltage = {}
      iface.BatteryVoltage = 3.3
      tank.initialize({ include_tank_battery: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties.BatteryVoltage).toBeUndefined()
      expect(iface.BatteryVoltage).toBeUndefined()
    })

    test('removes Temperature when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties.Temperature = {}
      iface.Temperature = 20
      tank.initialize({ include_tank_temperature: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties.Temperature).toBeUndefined()
      expect(iface.Temperature).toBeUndefined()
    })

    test('keeps Temperature when included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties.Temperature = {}
      tank.initialize({ include_tank_temperature: true }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties.Temperature).toBeDefined()
    })

    test('calls node.error and returns undefined for invalid capacity', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = tank.initialize({ tank_capacity: 0 }, ifaceDesc, iface, node)
      expect(node.error).toHaveBeenCalledWith('Tank capacity must be greater than 0')
      expect(result).toBeUndefined()
    })

    test('sets Capacity for valid positive value', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      tank.initialize({ tank_capacity: 0.5 }, ifaceDesc, iface, node)
      expect(iface.Capacity).toBe(0.5)
    })

    test('sets Level=50 with default_values', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      tank.initialize({ default_values: true }, ifaceDesc, iface, node)
      expect(iface.Level).toBe(50)
    })

    test('returns fluid type in status text', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = tank.initialize({ fluid_type: 7 }, ifaceDesc, iface, node)
      expect(result).toBe('Virtual diesel tank sensor')
    })
  })

  describe('format', () => {
    const fmt = tank.properties.FluidType.format
    test.each([
      [0, 'Fuel'],
      [5, 'Black water (sewage)'],
      [11, 'Raw water'],
      [99, 'unknown']
    ])('FluidType %i → %s', (v, expected) => {
      expect(fmt(v)).toBe(expected)
    })
  })
})

// ---------------------------------------------------------------------------
// temperature
// ---------------------------------------------------------------------------

describe('temperature', () => {
  describe('initialize', () => {
    test('sets TemperatureType from config', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      temperature.initialize({ temperature_type: 3 }, ifaceDesc, iface, node)
      expect(iface.TemperatureType).toBe(3)
    })

    test('defaults TemperatureType to 2 when not set', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      temperature.initialize({}, ifaceDesc, iface, node)
      expect(iface.TemperatureType).toBe(2)
    })

    test('removes Humidity when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties.Humidity = {}
      iface.Humidity = null
      temperature.initialize({ include_humidity: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties.Humidity).toBeUndefined()
    })

    test('removes Pressure when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties.Pressure = {}
      temperature.initialize({ include_pressure: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties.Pressure).toBeUndefined()
    })

    test('removes BatteryVoltage when not included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      ifaceDesc.properties.BatteryVoltage = {}
      iface.BatteryVoltage = 3.3
      temperature.initialize({ include_temp_battery: false }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties.BatteryVoltage).toBeUndefined()
    })

    test('sets BatteryVoltage to custom value when included', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      temperature.initialize({ include_temp_battery: true, temp_battery_voltage: 3.6 }, ifaceDesc, iface, node)
      expect(iface.BatteryVoltage).toBe(3.6)
    })

    test('sets Temperature=25 with default_values', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      temperature.initialize({ default_values: true }, ifaceDesc, iface, node)
      expect(iface.Temperature).toBe(25)
    })

    test('returns temperature type in status text', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      const result = temperature.initialize({ temperature_type: 1 }, ifaceDesc, iface, node)
      expect(result).toBe('Virtual fridge temperature sensor')
    })
  })

  describe('format', () => {
    const fmt = temperature.properties.TemperatureType.format
    test.each([
      [0, 'Battery'],
      [2, 'Generic'],
      [5, 'WaterHeater'],
      [6, 'Freezer'],
      [99, 'unknown']
    ])('TemperatureType %i → %s', (v, expected) => {
      expect(fmt(v)).toBe(expected)
    })
  })
})

// ---------------------------------------------------------------------------
// energymeter
// ---------------------------------------------------------------------------

describe('energymeter', () => {
  describe('properties', () => {
    it('defines properties, and handles "Position" property with correct format', () => {
      expect(energymeter.properties).toBeDefined()
      expect(typeof energymeter.properties).toBe('function')

      // a grid meter should not have Position or PositionIsAdjustable
      expect(energymeter.properties({ energymeter_role: 'gridmeter' }).Position).toBeUndefined()
      expect(energymeter.properties({ energymeter_role: 'gridmeter' }).PositionIsAdjustable).toBeUndefined()

      // other roles have Position and PositionIsAdjustable
      expect(energymeter.properties({}).Position).toBeDefined()
      expect(energymeter.properties({}).PositionIsAdjustable).toBeDefined()

      expect(energymeter.properties({}).Position.format(0)).toBe('output')
      expect(energymeter.properties({}).Position.format(1)).toBe('input')
    })

    it.each(['acload', 'heatpump', 'evcharger', 'inverter', 'generator'])('declares IsGenericEnergyMeter as 0 for role "%s"', (role) => {
      expect(energymeter.properties({ energymeter_role: role }).IsGenericEnergyMeter.value).toBe(0)
    })

    it('declares IsGenericEnergyMeter as 1 for role "gridmeter"', () => {
      expect(energymeter.properties({ energymeter_role: 'gridmeter' }).IsGenericEnergyMeter.value).toBe(1)
    })
  })

  describe('getServiceType', () => {
    it('maps each role to the correct Venus OS service type', () => {
      expect(energymeter.getServiceType({ energymeter_role: 'gridmeter' })).toBe('grid')
      expect(energymeter.getServiceType({ energymeter_role: 'heatpump' })).toBe('heatpump')
      expect(energymeter.getServiceType({ energymeter_role: 'acload' })).toBe('acload')
      expect(energymeter.getServiceType({ energymeter_role: 'evcharger' })).toBe('evcharger')
      expect(energymeter.getServiceType({ energymeter_role: 'inverter' })).toBe('pvinverter')
      expect(energymeter.getServiceType({ energymeter_role: 'generator' })).toBe('genset')
    })

    it('defaults to "grid" for unknown roles', () => {
      expect(energymeter.getServiceType({})).toBe('grid')
      expect(energymeter.getServiceType({ energymeter_role: 'unknown' })).toBe('grid')
    })
  })

  describe('shared properties', () => {
    it('provides a format function for each property', () => {
      const props = energymeter.__sharedProperties
      for (const [, prop] of Object.entries(props)) {
        expect(prop.format).toBeDefined()
        expect(typeof prop.format).toBe('function')
        expect(prop.format(null)).toBeDefined()
      }
    })

    it('Ac/Energy/Forward and Ac/Energy/Reverse have no default value to avoid spurious delta on first real write', () => {
      const props = energymeter.__sharedProperties
      expect(props['Ac/Energy/Forward'].value).toBeUndefined()
      expect(props['Ac/Energy/Reverse'].value).toBeUndefined()
    })
  })

  describe('productType', () => {
    it('exports productType as "energymeter" so index.js can override the D-Bus service name', () => {
      expect(energymeter.productType).toBe('energymeter')
    })
  })

  describe('initialize', () => {
    it('adds phase properties based on "energymeter_nrofphases" config', () => {
      const { ifaceDesc, iface, node } = makeFixtures()

      energymeter.initialize({ energymeter_nrofphases: 1 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Current']).toBeUndefined()
      expect(ifaceDesc.properties['Ac/L3/Current']).toBeUndefined()

      // ensure the format function is available
      expect(ifaceDesc.properties['Ac/L1/Current'].format).toBeDefined()
      expect(typeof ifaceDesc.properties['Ac/L1/Current'].format).toBe('function')
      expect(typeof ifaceDesc.properties['Ac/L1/Current'].format(0)).toBeDefined()

      const { ifaceDesc: desc2, iface: iface2, node: node2 } = makeFixtures()
      energymeter.initialize({ energymeter_nrofphases: 3 }, desc2, iface2, node2)
      expect(desc2.properties['Ac/L1/Current']).toBeDefined()
      expect(desc2.properties['Ac/L2/Current']).toBeDefined()
      expect(desc2.properties['Ac/L3/Current']).toBeDefined()
    })

    it('honors "config.default_values"', () => {
      const { ifaceDesc, iface, node } = makeFixtures()

      energymeter.initialize({ default_values: false }, ifaceDesc, iface, node)
      expect(iface['Ac/Power']).toBeUndefined()
      expect(iface['Ac/Energy/Forward']).toBeUndefined()
      expect(iface['Ac/Energy/Reverse']).toBeUndefined()

      energymeter.initialize({ default_values: true }, ifaceDesc, iface, node)
      expect(iface['Ac/Power']).toBe(0)
      expect(iface['Ac/Energy/Forward']).toBe(0)
      expect(iface['Ac/Energy/Reverse']).toBe(0)
      expect(iface['Ac/PowerFactor']).toBe(0)
    })

    it('shared energy properties have persist set', () => {
      expect(energymeter.__sharedProperties['Ac/Energy/Forward'].persist).toBeDefined()
      expect(energymeter.__sharedProperties['Ac/Energy/Reverse'].persist).toBeDefined()
    })

    it('phase energy properties added by initialize have persist set', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      energymeter.initialize({ energymeter_nrofphases: 2 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L1/Energy/Forward'].persist).toBeDefined()
      expect(ifaceDesc.properties['Ac/L1/Energy/Reverse'].persist).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Energy/Forward'].persist).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Energy/Reverse'].persist).toBeDefined()
    })

    it.each(['acload', 'evcharger', 'heatpump'])('sets Position from config for role "%s"', (role) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      energymeter.initialize({ energymeter_role: role, energymeter_position: 1 }, ifaceDesc, iface, node)
      expect(iface.Position).toBe(1)
    })

    it.each(['acload', 'evcharger', 'heatpump'])('defaults Position to 0 for role "%s" when not set', (role) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      energymeter.initialize({ energymeter_role: role }, ifaceDesc, iface, node)
      expect(iface.Position).toBe(0)
    })

    it.each(['gridmeter', 'generator', 'inverter'])('ignores energymeter_position for role "%s"', (role) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      energymeter.initialize({ energymeter_role: role, energymeter_position: 1 }, ifaceDesc, iface, node)
      expect(iface.Position).toBeUndefined()
    })

    it.each(['acload', 'evcharger', 'heatpump'])('labels single-phase properties with the configured phasesetting for role "%s"', (role) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      energymeter.initialize({ energymeter_role: role, energymeter_nrofphases: 1, energymeter_phasesetting: 3 }, ifaceDesc, iface, node)
      expect(ifaceDesc.properties['Ac/L3/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeUndefined()
      expect(iface.PhaseSetting).toBe(3)
    })

    it.each(['acload', 'evcharger', 'heatpump'])('defaults phasesetting to 1 (L1) for role "%s" when not set', (role) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      energymeter.initialize({ energymeter_role: role, energymeter_nrofphases: 1 }, ifaceDesc, iface, node)
      expect(iface.PhaseSetting).toBe(1)
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
    })

    it.each(['gridmeter', 'generator', 'inverter'])('ignores energymeter_phasesetting for role "%s"', (role) => {
      const { ifaceDesc, iface, node } = makeFixtures()
      energymeter.initialize({ energymeter_role: role, energymeter_nrofphases: 1, energymeter_phasesetting: 3 }, ifaceDesc, iface, node)
      expect(iface.PhaseSetting).toBeUndefined()
      expect(ifaceDesc.properties.PhaseSetting).toBeUndefined()
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
    })

    it('does not add PhaseSetting for multi-phase acload role', () => {
      const { ifaceDesc, iface, node } = makeFixtures()
      energymeter.initialize({ energymeter_role: 'acload', energymeter_nrofphases: 3, energymeter_phasesetting: 2 }, ifaceDesc, iface, node)
      expect(iface.PhaseSetting).toBeUndefined()
      expect(ifaceDesc.properties.PhaseSetting).toBeUndefined()
      expect(ifaceDesc.properties['Ac/L1/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L2/Current']).toBeDefined()
      expect(ifaceDesc.properties['Ac/L3/Current']).toBeDefined()
    })
  })
})
