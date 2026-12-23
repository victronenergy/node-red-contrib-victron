// test/victron-virtual-outputs.test.js
/* eslint-env jest */
const { calculateOutputs, getOutputLabels, determineOutputLabel, outputLayout, updateOutputs } = require('./fixtures/victron-virtual-functions.cjs')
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
  const caps = {
    evcs: { supportsS2: true, powerGuardDirections: ['consumption'] },
    pvinverter: { supportsS2: false, powerGuardDirections: ['production'] },
    switch: { supportsS2: false }
  }
  const dimmable = { device: 'switch', switch_1_type: SWITCH_TYPE_MAP.DIMMABLE }
  const toggle = { device: 'switch', switch_1_type: SWITCH_TYPE_MAP.TOGGLE }

  test.each([
    [{ device: 'evcs' }, caps, ['Passthrough']],
    [{ device: 'evcs', enable_s2support: true }, caps, ['Passthrough', 'S2 communication']],
    [{ device: 'evcs', powerguard_consumption: true }, caps, ['Passthrough', 'PowerGuard']],
    [{ device: 'evcs', enable_s2support: true, powerguard_consumption: true }, caps, ['Passthrough', 'S2 communication', 'PowerGuard']],
    [{ device: 'evcs', powerguard_production: true }, caps, ['Passthrough']],
    [{ device: 'pvinverter', enable_s2support: true, powerguard_production: true }, caps, ['Passthrough', 'PowerGuard']],
    [{ device: 'pvinverter', powerguard_production: true }, {}, ['Passthrough']]
  ])('%j has the outputs %j', (node, capabilities, labels) => {
    const count = calculateOutputs(node.device, node, capabilities)
    expect(Array.from({ length: count }, (_, index) => determineOutputLabel(node, index, capabilities))).toEqual(labels)
  })

  describe('updateOutputs on Done', () => {
    let outputsInput

    beforeEach(() => {
      outputsInput = { val: jest.fn() }
      global.$ = jest.fn(() => outputsInput)
    })

    afterEach(() => { delete global.$ })

    test.each([
      ['unticking S2 moves PowerGuard', { device: 'evcs', enable_s2support: true, powerguard_consumption: true }, { device: 'evcs', powerguard_consumption: true }, { 0: 0, 1: -1, 2: 1 }, 2],
      ['ticking S2 moves PowerGuard', { device: 'evcs', powerguard_consumption: true }, { device: 'evcs', enable_s2support: true, powerguard_consumption: true }, { 0: 0, 1: 2, s2: 1 }, 3],
      ['ticking PowerGuard adds an output', { device: 'evcs' }, { device: 'evcs', powerguard_consumption: true }, { 0: 0, powerguard: 1 }, 2],
      ['nothing changed', { device: 'evcs', enable_s2support: true }, { device: 'evcs', enable_s2support: true }, { 0: 0, 1: 1 }, 2],
      ['a switch type with fewer outputs', dimmable, toggle, { 0: 0, 1: 1, 2: -1 }, 2]
    ])('%s', (_, saved, edited, map, count) => {
      const context = { ...edited }
      updateOutputs(context, caps, outputLayout(saved, caps))
      expect(global.$).toHaveBeenCalledWith('#node-input-outputs')
      expect(JSON.parse(outputsInput.val.mock.calls[0][0])).toEqual(map)
      expect(context.outputs).toBe(count)
    })

    test('writes the count while the dialog is open', () => {
      updateOutputs({ device: 'evcs', powerguard_consumption: true }, caps)
      expect(outputsInput.val).toHaveBeenCalledWith(2)
    })
  })
})
