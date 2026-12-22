/* eslint-env jest */

const { sanitizeIdForDbus, createDebouncedSetters, getPersistedChangedProps } = require('../src/nodes/victron-virtual-dbus-helpers')
const { debounce } = require('../src/services/utils')

describe('sanitizeIdForDbus', () => {
  it('leaves purely alphanumeric IDs unchanged', () => {
    expect(sanitizeIdForDbus('a1b2c3d4e5f6a7b8')).toBe('a1b2c3d4e5f6a7b8')
  })

  it('leaves underscores unchanged', () => {
    expect(sanitizeIdForDbus('abc_123')).toBe('abc_123')
  })

  it('replaces the hyphen introduced by subflow instance ID concatenation', () => {
    expect(sanitizeIdForDbus('abc12345.56789abc-def67890.12345def')).toBe('abc12345_56789abc_def67890_12345def')
  })

  it('replaces dots in old-format Node-RED IDs', () => {
    expect(sanitizeIdForDbus('3f4a9c2d.5e6b78')).toBe('3f4a9c2d_5e6b78')
  })

  it('handles empty string', () => {
    expect(sanitizeIdForDbus('')).toBe('')
  })
})

describe('createDebouncedSetters', () => {
  const DELAY = 100

  function createNode (properties) {
    return { ifaceDesc: { properties }, setValuesLocally: jest.fn(), error: jest.fn() }
  }

  const properties = {
    'Position/Latitude': { type: 'd', debounceGroup: 'position' },
    'Position/Longitude': { type: 'd', debounceGroup: 'position' },
    Speed: { type: 'd' }
  }

  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  describe('getDebouncedSetter', () => {
    test('applies an ungrouped key on its own after the delay', () => {
      const node = createNode(properties)
      const { getDebouncedSetter } = createDebouncedSetters(node, debounce, DELAY)

      getDebouncedSetter('Speed')(1)
      getDebouncedSetter('Speed')(2)
      expect(node.setValuesLocally).not.toHaveBeenCalled()

      jest.advanceTimersByTime(DELAY)
      expect(node.setValuesLocally).toHaveBeenCalledTimes(1)
      expect(node.setValuesLocally).toHaveBeenCalledWith({ Speed: 2 })
    })

    test('applies keys of the same debounceGroup in one update', () => {
      const node = createNode(properties)
      const { getDebouncedSetter } = createDebouncedSetters(node, debounce, DELAY)

      getDebouncedSetter('Position/Latitude')(52.1)
      getDebouncedSetter('Position/Longitude')(5.1)
      jest.advanceTimersByTime(DELAY)

      expect(node.setValuesLocally).toHaveBeenCalledTimes(1)
      expect(node.setValuesLocally).toHaveBeenCalledWith({ 'Position/Latitude': 52.1, 'Position/Longitude': 5.1 })
    })

    test('keeps the group separate from ungrouped keys', () => {
      const node = createNode(properties)
      const { getDebouncedSetter } = createDebouncedSetters(node, debounce, DELAY)

      getDebouncedSetter('Position/Latitude')(52.1)
      getDebouncedSetter('Speed')(3)
      jest.advanceTimersByTime(DELAY)

      expect(node.setValuesLocally).toHaveBeenCalledWith({ 'Position/Latitude': 52.1 })
      expect(node.setValuesLocally).toHaveBeenCalledWith({ Speed: 3 })
    })
  })

  describe('grouped keys', () => {
    test('merges values from separate messages within the delay', () => {
      const node = createNode(properties)
      const { getDebouncedSetter } = createDebouncedSetters(node, debounce, DELAY)

      getDebouncedSetter('Position/Latitude')(52.1)
      getDebouncedSetter('Position/Longitude')(5.1)
      jest.advanceTimersByTime(DELAY / 2)
      getDebouncedSetter('Position/Latitude')(52.2)
      jest.advanceTimersByTime(DELAY)

      expect(node.setValuesLocally).toHaveBeenCalledTimes(1)
      expect(node.setValuesLocally).toHaveBeenCalledWith({ 'Position/Latitude': 52.2, 'Position/Longitude': 5.1 })
    })

    // Review on #616: updates arriving faster than the delay kept postponing the group forever
    test('applies a group that keeps receiving updates within a bounded time', () => {
      const node = createNode(properties)
      const { getDebouncedSetter } = createDebouncedSetters(node, debounce, DELAY)

      for (let i = 0; i < 10; i++) {
        getDebouncedSetter(i % 2 ? 'Position/Latitude' : 'Position/Longitude')(i)
        jest.advanceTimersByTime(DELAY * 0.6)
      }

      expect(node.setValuesLocally).toHaveBeenCalledTimes(1)
      expect(node.setValuesLocally).toHaveBeenCalledWith({ 'Position/Latitude': 7, 'Position/Longitude': 8 })
    })

    describe('debounceBoundary', () => {
      const boundaryProperties = {
        Status: { type: 'i', debounceGroup: 'evcs', debounceBoundary: true },
        'Ac/Power': { type: 'd', debounceGroup: 'evcs' }
      }

      test('applies values from earlier messages before a changed boundary value', () => {
        const node = { ...createNode(boundaryProperties), iface: { Status: 0 } }
        const { applyInput } = createDebouncedSetters(node, debounce, DELAY)

        applyInput({ '/Ac/Power': 100 })
        applyInput({ '/Status': 1, '/Ac/Power': 200 })
        jest.advanceTimersByTime(DELAY)

        expect(node.setValuesLocally.mock.calls).toEqual([[{ '/Ac/Power': 100 }], [{ '/Status': 1, '/Ac/Power': 200 }]])
      })

      test('keeps merging when the boundary value does not change', () => {
        const node = { ...createNode(boundaryProperties), iface: { Status: 2 } }
        const { applyInput } = createDebouncedSetters(node, debounce, DELAY)

        applyInput({ '/Status': 2, '/Ac/Power': 100 })
        applyInput({ '/Status': 2, '/Ac/Power': 200 })
        jest.advanceTimersByTime(DELAY)

        expect(node.setValuesLocally.mock.calls).toEqual([[{ '/Status': 2, '/Ac/Power': 200 }]])
      })
    })

    test('does not re-apply values from an earlier update', () => {
      const node = createNode(properties)
      const { getDebouncedSetter } = createDebouncedSetters(node, debounce, DELAY)

      getDebouncedSetter('Position/Latitude')(52.1)
      getDebouncedSetter('Position/Longitude')(5.1)
      jest.advanceTimersByTime(DELAY)
      getDebouncedSetter('Position/Longitude')(5.2)
      jest.advanceTimersByTime(DELAY)

      expect(node.setValuesLocally).toHaveBeenLastCalledWith({ 'Position/Longitude': 5.2 })
    })

    // The node help documents payload keys with a leading slash
    test('groups keys given with a leading slash', () => {
      const node = createNode(properties)
      const { getDebouncedSetter } = createDebouncedSetters(node, debounce, DELAY)

      getDebouncedSetter('/Position/Latitude')(52.1)
      getDebouncedSetter('/Position/Longitude')(5.1)
      jest.advanceTimersByTime(DELAY)

      expect(node.setValuesLocally).toHaveBeenCalledTimes(1)
      expect(node.setValuesLocally).toHaveBeenCalledWith({ '/Position/Latitude': 52.1, '/Position/Longitude': 5.1 })
    })

    test('reports a failing update and recovers on the next one', () => {
      const node = createNode(properties)
      node.setValuesLocally.mockImplementationOnce(() => { throw new Error('boom') })
      const { getDebouncedSetter } = createDebouncedSetters(node, debounce, DELAY)

      getDebouncedSetter('Position/Latitude')(52.1)
      jest.advanceTimersByTime(DELAY)
      expect(node.error).toHaveBeenCalledWith(expect.stringContaining('boom'))

      getDebouncedSetter('Position/Longitude')(5.2)
      jest.advanceTimersByTime(DELAY)
      expect(node.setValuesLocally).toHaveBeenLastCalledWith({ 'Position/Longitude': 5.2 })
    })
  })

  describe('shouldApplyImmediately', () => {
    test.each(['Start', '/Start'])('honours the immediate flag for %s', (key) => {
      const { shouldApplyImmediately } = createDebouncedSetters(createNode({ Start: { type: 'i', immediate: true } }), debounce, DELAY)
      expect(shouldApplyImmediately(key)).toBe(true)
    })
  })
})

describe('getPersistedChangedProps', () => {
  const item = (path, value) => [path, [['Value', ['d', value]], ['Text', ['s', String(value)]]]]
  const ifaceDesc = {
    properties: {
      'Ac/Power': { type: 'd' },
      ChargingTime: { type: 'i' },
      'Session/Energy': { type: 'd', persist: 60 },
      SetCurrent: { type: 'd', persist: true }
    }
  }

  test('returns persisted properties anywhere in the ItemsChanged payload, not only the first', () => {
    const items = [item('/ChargingTime', 10), item('/Session/Energy', 1.5), item('/Ac/Power', 7200), item('/SetCurrent', 16)]
    expect(getPersistedChangedProps(items, ifaceDesc)).toEqual(['Session/Energy', 'SetCurrent'])
  })

  test('returns nothing when no changed property is persisted', () => {
    expect(getPersistedChangedProps([item('/Ac/Power', 1)], ifaceDesc)).toEqual([])
  })

  test('ignores properties unknown to the interface', () => {
    expect(getPersistedChangedProps([item('/Unknown', 1)], ifaceDesc)).toEqual([])
  })
})

describe('requestServiceName', () => {
  const { EventEmitter } = require('events')
  const { requestServiceName } = require('../src/nodes/victron-virtual-dbus-helpers')
  const NAME = 'com.victronenergy.switch.virtual_test'
  const nameAcquired = (name = NAME) => ({ type: 4, interface: 'org.freedesktop.DBus', member: 'NameAcquired', body: [name] })

  function setup (reply) {
    const bus = { connection: new EventEmitter(), requestName: jest.fn((_n, _f, cb) => reply(cb)) }
    const callbacks = { onAcquired: jest.fn(), onQueued: jest.fn(), onError: jest.fn() }
    const stopWaiting = requestServiceName(bus, NAME, callbacks)
    return { bus, callbacks, stopWaiting }
  }

  it('requests the name with flags 0 so it queues behind a stale owner', () => {
    const { bus } = setup(cb => cb(null, 1))
    expect(bus.requestName).toHaveBeenCalledWith(NAME, 0x0, expect.any(Function))
  })

  it.each([1, 4])('calls onAcquired for reply %i', (code) => {
    const { callbacks } = setup(cb => cb(null, code))
    expect(callbacks.onAcquired).toHaveBeenCalledTimes(1)
    expect(callbacks.onQueued).not.toHaveBeenCalled()
  })

  it('calls onQueued, then onAcquired when the bus hands the name over', () => {
    const { bus, callbacks } = setup(cb => cb(null, 2))
    expect(callbacks.onQueued).toHaveBeenCalledTimes(1)
    expect(callbacks.onAcquired).not.toHaveBeenCalled()

    bus.connection.emit('message', nameAcquired('com.victronenergy.switch.virtual_other'))
    expect(callbacks.onAcquired).not.toHaveBeenCalled()

    bus.connection.emit('message', nameAcquired())
    bus.connection.emit('message', nameAcquired())
    expect(callbacks.onAcquired).toHaveBeenCalledTimes(1)
    expect(bus.connection.listenerCount('message')).toBe(0)
  })

  it('ignores NameAcquired after stopWaiting', () => {
    const { bus, callbacks, stopWaiting } = setup(cb => cb(null, 2))
    stopWaiting()
    bus.connection.emit('message', nameAcquired())
    expect(callbacks.onAcquired).not.toHaveBeenCalled()
    expect(bus.connection.listenerCount('message')).toBe(0)
  })

  it('treats EXISTS (3) as an error', () => {
    const { callbacks } = setup(cb => cb(null, 3))
    expect(callbacks.onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Dbus errorcode 3' }))
    expect(callbacks.onAcquired).not.toHaveBeenCalled()
  })

  it('passes bus errors to onError', () => {
    const { callbacks } = setup(cb => cb(new Error('boom')))
    expect(callbacks.onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }))
  })
})
