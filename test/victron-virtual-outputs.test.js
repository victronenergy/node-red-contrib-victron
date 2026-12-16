// test/victron-virtual-outputs.test.js
/* eslint-env jest */
const { calculateOutputs, getOutputLabels, determineOutputLabel, outputRoles, updateOutputs } = require('./fixtures/victron-virtual-functions.cjs')
const { SWITCH_TYPE_MAP, SWITCH_OUTPUT_CONFIG } = require('../src/nodes/victron-virtual-constants')

describe('calculateOutputs', () => {
  describe('non-switch devices', () => {
    test('battery has 1 output (passthrough only)', () => {
      expect(calculateOutputs('battery', {})).toBe(1)
    })

    test('gps has 1 output (passthrough only)', () => {
      expect(calculateOutputs('gps', {})).toBe(1)
    })

    test('meteo has 1 output (passthrough only)', () => {
      expect(calculateOutputs('meteo', {})).toBe(1)
    })

    test('pulsemeter has 2 outputs (passthrough + aggregate)', () => {
      expect(calculateOutputs('pulsemeter', {})).toBe(2)
    })

    test('unknown device defaults to 1 output', () => {
      expect(calculateOutputs('unknown-device', {})).toBe(1)
    })

    test('undefined device defaults to 1 output', () => {
      expect(calculateOutputs(undefined, {})).toBe(1)
    })
  })

  describe('switch devices', () => {
    test('momentary switch has 2 outputs (passthrough + state)', () => {
      const config = { switch_1_type: String(SWITCH_TYPE_MAP.MOMENTARY) }
      expect(calculateOutputs('switch', config)).toBe(2)
    })

    test('toggle switch has 2 outputs (passthrough + state)', () => {
      const config = { switch_1_type: String(SWITCH_TYPE_MAP.TOGGLE) }
      expect(calculateOutputs('switch', config)).toBe(2)
    })

    test('dimmable switch has 3 outputs (passthrough + state + dimming)', () => {
      const config = { switch_1_type: String(SWITCH_TYPE_MAP.DIMMABLE) }
      expect(calculateOutputs('switch', config)).toBe(3)
    })

    test('temperature setpoint switch has 2 outputs (passthrough + temperature, NO state)', () => {
      const config = { switch_1_type: String(SWITCH_TYPE_MAP.TEMPERATURE_SETPOINT) }
      expect(calculateOutputs('switch', config)).toBe(2)
    })

    test('stepped switch has 3 outputs (passthrough + state + value)', () => {
      const config = { switch_1_type: String(SWITCH_TYPE_MAP.STEPPED) }
      expect(calculateOutputs('switch', config)).toBe(3)
    })

    test('dropdown switch has 2 outputs (passthrough + state)', () => {
      const config = { switch_1_type: String(SWITCH_TYPE_MAP.DROPDOWN) }
      expect(calculateOutputs('switch', config)).toBe(2)
    })

    test('basic slider switch has 2 outputs (passthrough + value)', () => {
      const config = { switch_1_type: String(SWITCH_TYPE_MAP.BASIC_SLIDER) }
      expect(calculateOutputs('switch', config)).toBe(2)
    })

    test('numeric input switch has 3 outputs (passthrough + state + value)', () => {
      const config = { switch_1_type: String(SWITCH_TYPE_MAP.NUMERIC_INPUT) }
      expect(calculateOutputs('switch', config)).toBe(3)
    })

    test('three-state switch has 3 outputs (passthrough + state + auto)', () => {
      const config = { switch_1_type: String(SWITCH_TYPE_MAP.THREE_STATE) }
      expect(calculateOutputs('switch', config)).toBe(3)
    })

    test('bilge pump switch has 2 outputs (passthrough + state with msg.status)', () => {
      const config = { switch_1_type: String(SWITCH_TYPE_MAP.BILGE_PUMP) }
      expect(calculateOutputs('switch', config)).toBe(2)
    })

    test('switch without type config defaults to toggle (2 outputs)', () => {
      expect(calculateOutputs('switch', {})).toBe(2)
    })

    test('switch with undefined type defaults to toggle (2 outputs)', () => {
      const config = { switch_1_type: undefined }
      expect(calculateOutputs('switch', config)).toBe(2)
    })

    test('switch with invalid type defaults to toggle (2 outputs)', () => {
      const config = { switch_1_type: 'invalid' }
      expect(calculateOutputs('switch', config)).toBe(2)
    })

    test('switch with numeric type (not string)', () => {
      const config = { switch_1_type: SWITCH_TYPE_MAP.DIMMABLE }
      expect(calculateOutputs('switch', config)).toBe(3)
    })
  })

  describe('edge cases', () => {
    test('handles null config', () => {
      expect(calculateOutputs('battery', null)).toBe(1)
    })

    test('handles undefined config', () => {
      expect(calculateOutputs('switch', undefined)).toBe(2)
    })

    test('handles empty string device', () => {
      expect(calculateOutputs('', {})).toBe(1)
    })
  })

  describe('validates against SWITCH_OUTPUT_CONFIG', () => {
    test('all switch types in SWITCH_OUTPUT_CONFIG are covered', () => {
      Object.keys(SWITCH_OUTPUT_CONFIG).forEach(typeKey => {
        const config = { switch_1_type: typeKey }
        const outputs = calculateOutputs('switch', config)
        expect(outputs).toBe(SWITCH_OUTPUT_CONFIG[typeKey])
      })
    })
  })

  describe('S2-capable devices (generic, capability-driven)', () => {
    test('device with supportsS2 capability and enable_s2support has 2 outputs', () => {
      const caps = { acload: { supportsS2: true } }
      expect(calculateOutputs('acload', { enable_s2support: true }, caps)).toBe(2)
    })

    test('device with supportsS2 capability but enable_s2support false has 1 output', () => {
      const caps = { acload: { supportsS2: true } }
      expect(calculateOutputs('acload', { enable_s2support: false }, caps)).toBe(1)
    })

    test('an external device type with supportsS2 gets 2 outputs generically', () => {
      const caps = { 'my-custom-acload': { supportsS2: true } }
      expect(calculateOutputs('my-custom-acload', { enable_s2support: true }, caps)).toBe(2)
    })

    test('a device without a capabilities entry defaults to 1 output regardless of enable_s2support', () => {
      expect(calculateOutputs('unknown-device', { enable_s2support: true }, {})).toBe(1)
    })
  })
})

describe('getOutputLabels', () => {
  describe('non-switch devices', () => {
    test('battery has only passthrough label', () => {
      expect(getOutputLabels('battery', {})).toEqual(['Passthrough'])
    })

    test('gps has only passthrough label', () => {
      expect(getOutputLabels('gps', {})).toEqual(['Passthrough'])
    })

    test('pulsemeter has passthrough and aggregate labels', () => {
      expect(getOutputLabels({ device: 'pulsemeter' })).toEqual(['Passthrough', 'Aggregate'])
    })
  })

  describe('switch devices', () => {
    test('momentary switch has passthrough and state labels', () => {
      const context = { device: 'switch', switch_1_type: String(SWITCH_TYPE_MAP.MOMENTARY) }
      expect(getOutputLabels(context)).toEqual(['Passthrough', 'State'])
    })

    test('toggle switch has passthrough and state labels', () => {
      const context = { device: 'switch', switch_1_type: String(SWITCH_TYPE_MAP.TOGGLE) }
      expect(getOutputLabels(context)).toEqual(['Passthrough', 'State'])
    })

    test('dimmable switch has passthrough, state, and dimming labels', () => {
      const context = { device: 'switch', switch_1_type: String(SWITCH_TYPE_MAP.DIMMABLE) }
      expect(getOutputLabels(context)).toEqual(['Passthrough', 'State', 'Dimming'])
    })

    test('temperature setpoint has passthrough and temperature labels (NO state)', () => {
      const context = { device: 'switch', switch_1_type: String(SWITCH_TYPE_MAP.TEMPERATURE_SETPOINT) }
      expect(getOutputLabels(context)).toEqual(['Passthrough', 'Temperature'])
    })

    test('stepped switch has passthrough, state, and value labels', () => {
      const context = { device: 'switch', switch_1_type: String(SWITCH_TYPE_MAP.STEPPED) }
      expect(getOutputLabels(context)).toEqual(['Passthrough', 'State', 'Value'])
    })

    test('dropdown has passthrough and selected labels', () => {
      const context = { device: 'switch', switch_1_type: String(SWITCH_TYPE_MAP.DROPDOWN) }
      expect(getOutputLabels(context)).toEqual(['Passthrough', 'Selected'])
    })

    test('basic slider has passthrough and value labels', () => {
      const context = { device: 'switch', switch_1_type: String(SWITCH_TYPE_MAP.BASIC_SLIDER) }
      expect(getOutputLabels(context)).toEqual(['Passthrough', 'Value']) // Removed 'State'
    })

    test('numeric input has passthrough, state, and value labels', () => {
      const context = { device: 'switch', switch_1_type: String(SWITCH_TYPE_MAP.NUMERIC_INPUT) }
      expect(getOutputLabels(context)).toEqual(['Passthrough', 'State', 'Value'])
    })

    test('three-state switch has passthrough, state, and auto mode labels', () => {
      const context = { device: 'switch', switch_1_type: String(SWITCH_TYPE_MAP.THREE_STATE) }
      expect(getOutputLabels(context)).toEqual(['Passthrough', 'State', 'Auto mode'])
    })

    test('bilge pump has passthrough and state labels', () => {
      const context = { device: 'switch', switch_1_type: String(SWITCH_TYPE_MAP.BILGE_PUMP) }
      expect(getOutputLabels(context)).toEqual(['Passthrough', 'State'])
    })

    test('switch without type defaults to toggle labels', () => {
      const context = { device: 'switch' }
      expect(getOutputLabels(context)).toEqual(['Passthrough', 'State'])
    })
  })

  describe('edge cases', () => {
    test('handles null config', () => {
      expect(getOutputLabels('battery', null)).toEqual(['Passthrough'])
    })

    test('handles undefined device', () => {
      expect(getOutputLabels(undefined, {})).toEqual(['Passthrough'])
    })
  })

  describe('label count matches output count', () => {
    test('label array length equals output count for all switch types', () => {
      Object.values(SWITCH_TYPE_MAP).forEach(switchType => {
        const context = { device: 'switch', switch_1_type: String(switchType) }
        const outputs = calculateOutputs('switch', { switch_1_type: String(switchType) })
        const labels = getOutputLabels(context)
        expect(labels.length).toBe(outputs)
      })
    })
  })
})

describe('S2 and PowerGuard outputs', () => {
  const capabilities = {
    acload: { supportsS2: true, powerGuardDirections: [] },
    evcs: { supportsS2: true, powerGuardDirections: ['consumption'] },
    pvinverter: { supportsS2: false, powerGuardDirections: ['production'] },
    bidirectional: { supportsS2: false, powerGuardDirections: ['consumption', 'production'] }
  }

  test.each([
    ['evcs', {}, ['Passthrough']],
    ['evcs', { enable_s2support: true }, ['Passthrough', 'S2 communication']],
    ['evcs', { powerguard_consumption: true }, ['Passthrough', 'PowerGuard']],
    ['evcs', { enable_s2support: true, powerguard_consumption: true }, ['Passthrough', 'S2 communication', 'PowerGuard']],
    ['evcs', { powerguard_production: true }, ['Passthrough']],
    ['pvinverter', { powerguard_production: true }, ['Passthrough', 'PowerGuard']],
    ['pvinverter', { powerguard_consumption: true }, ['Passthrough']],
    ['bidirectional', { powerguard_consumption: true, powerguard_production: true }, ['Passthrough', 'PowerGuard']],
    ['acload', { enable_s2support: true, powerguard_consumption: true }, ['Passthrough', 'S2 communication']],
    ['switch', { enable_s2support: true, powerguard_consumption: true }, ['Passthrough', 'State']]
  ])('%s with %j has the outputs %j', (device, config, labels) => {
    const node = { device, ...config }
    expect(calculateOutputs(device, config, capabilities)).toBe(labels.length)
    expect(labels.map((_, index) => determineOutputLabel(node, index, capabilities))).toEqual(labels)
  })

  describe('updateOutputs on Done', () => {
    let input

    beforeEach(() => {
      input = { val: jest.fn() }
      global.$ = jest.fn(() => input)
    })

    afterEach(() => { delete global.$ })

    test.each([
      ['unticking S2 moves PowerGuard up',
        { device: 'evcs', enable_s2support: true, powerguard_consumption: true },
        { enable_s2support: false },
        { 0: 0, 1: -1, 2: 1 }],
      ['ticking S2 moves PowerGuard down',
        { device: 'evcs', powerguard_consumption: true },
        { enable_s2support: true },
        { 0: 0, 1: 2, s2: 1 }],
      ['unticking PowerGuard removes the last output',
        { device: 'evcs', enable_s2support: true, powerguard_consumption: true },
        { powerguard_consumption: false },
        { 0: 0, 1: 1, 2: -1 }],
      ['a second direction keeps the one PowerGuard output',
        { device: 'bidirectional', powerguard_consumption: true },
        { powerguard_production: true },
        { 0: 0, 1: 1 }],
      ['a node without the options stays as it is',
        { device: 'evcs' },
        {},
        { 0: 0 }],
      ['a switch type with fewer outputs removes the last one',
        { device: 'switch', switch_1_type: SWITCH_TYPE_MAP.DIMMABLE },
        { switch_1_type: SWITCH_TYPE_MAP.TEMPERATURE_SETPOINT },
        { 0: 0, 1: 1, 2: -1 }],
      ['a switch type with more outputs adds one',
        { device: 'switch', switch_1_type: SWITCH_TYPE_MAP.TOGGLE },
        { switch_1_type: SWITCH_TYPE_MAP.DIMMABLE },
        { 0: 0, 1: 1, 'device-2': 2 }],
      ['another device type keeps the output at its index',
        { device: 'switch', switch_1_type: SWITCH_TYPE_MAP.TOGGLE },
        { device: 'pulsemeter' },
        { 0: 0, 1: 1 }, 2]
    ])('%s', (_, saved, edits, map) => {
      const context = { ...saved, ...edits }
      updateOutputs(context, capabilities, outputRoles(saved, capabilities))
      expect(global.$).toHaveBeenCalledWith('#node-input-outputs')
      expect(JSON.parse(input.val.mock.calls[0][0])).toEqual(map)
    })

    // Node-RED compares the field with node.outputs to record the change for Deploy and Undo.
    test('leaves node.outputs for Node-RED to set from the field', () => {
      const context = { device: 'evcs', powerguard_consumption: true, outputs: 1 }
      updateOutputs(context, capabilities, outputRoles(context, capabilities))
      expect(context.outputs).toBe(1)
    })

    test('writes the output count while the dialog is open', () => {
      const context = { device: 'evcs', enable_s2support: true, powerguard_consumption: true }
      updateOutputs(context, capabilities)
      expect(input.val).toHaveBeenCalledWith(3)
    })
  })
})
