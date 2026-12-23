const {
  parseItemsChangedEntry,
  processItemsChanged
} = require('../src/services/core/dbus-message-processor')

describe('dbus message processing', () => {
  const entryWithBothFields = [
    '/Ac/L1/Power',
    [
      [
        'Text',
        [
          [{ type: 's', child: [] }],
          ['1332W']
        ]
      ],
      [
        'Value',
        [
          [{ type: 'd', child: [] }],
          [1331.7]
        ]
      ]
    ]
  ]

  const entryWithValueOnly = [
    '/Ac/Frequency',
    [
      [
        'Value',
        [
          [{ type: 'd', child: [] }],
          [49.971000000000004]
        ]
      ]
    ]
  ]

  describe('parseItemsChangedEntry', () => {
    test('parses entry with both Value and Text', () => {
      const result = parseItemsChangedEntry(entryWithBothFields)

      expect(result.path).toBe('/Ac/L1/Power')
      expect(result.value).toBe(1331.7)
      expect(result.text).toBe('1332W')
      expect(result.changed).toBe(true)
    })

    test('parses entry with Value only (the fix for issue #267)', () => {
      const result = parseItemsChangedEntry(entryWithValueOnly)

      expect(result.path).toBe('/Ac/Frequency')
      expect(result.value).toBe(49.971000000000004)
      expect(result.text).toBeUndefined()
      expect(result.changed).toBe(true)
    })
  })

  describe('processItemsChanged', () => {
    const sender = 'com.victronenergy.vebus.ttyUSB0'
    const services = () => ({ [sender]: { name: sender, deviceInstance: 0 } })

    test('processes complete message with mixed entry types', () => {
      const msg = { sender, body: [[entryWithBothFields, entryWithValueOnly]] }

      const result = processItemsChanged(msg, services(), jest.fn())

      expect(result).toHaveLength(2)
      expect(result[0].path).toBe('/Ac/L1/Power')
      expect(result[0].text).toBe('1332W')
      expect(result[1].path).toBe('/Ac/Frequency')
      expect(result[1].text).toBeUndefined()
    })

    test.each([
      ['a null value', [['Value', [[], [null]]]]],
      ['an empty value wrapper', [['Value', [[], []]]]],
      ['only a Text', [['Text', [[], ['5']]]]],
      ['no properties', []]
    ])('skips an entry with %s and keeps the device instance', (_, properties) => {
      const knownServices = services()
      const msg = { sender, body: [[['/DeviceInstance', properties]]] }

      expect(processItemsChanged(msg, knownServices, jest.fn())).toHaveLength(0)
      expect(knownServices[sender].deviceInstance).toBe(0)
    })

    test.each([
      ['a string', '/Ac/L1/Power'],
      ['a one-character string', 'x'],
      ['an empty array', []],
      ['null', null],
      ['a path with a string for properties', ['/p', 'str']],
      ['a path with a property that has no variant', ['/p', [['Value', 5]]]],
      ['a path with a null property', ['/p', [null]]]
    ])('skips an entry that is %s with a warning, and keeps the others', (_, badEntry) => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const msg = { sender, body: [[badEntry, entryWithValueOnly]] }

        const result = processItemsChanged(msg, services(), jest.fn())

        expect(result.map(m => m.path)).toEqual(['/Ac/Frequency'])
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(sender))
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('skips entries from a sender that is not a known service', () => {
      const msg = { sender: ':1.99', body: [[entryWithValueOnly]] }

      expect(processItemsChanged(msg, services(), jest.fn())).toHaveLength(0)
    })
  })
})
