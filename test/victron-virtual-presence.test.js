/* eslint-env jest */

const { EventEmitter } = require('events')
const { makeSetPresence } = require('../src/nodes/victron-virtual/helpers')

describe('makeSetPresence', () => {
  function createMockNode (presenceConnected = true) {
    return {
      presenceConnected,
      serviceName: 'com.victronenergy.battery.virtual_test',
      status: jest.fn(),
      warn: jest.fn(),
      bus: {
        connection: new EventEmitter(),
        requestName: jest.fn(),
        releaseName: jest.fn()
      }
    }
  }

  const text = 'Virtual battery'
  const iface = { DeviceInstance: 100 }

  describe('disconnect', () => {
    test('releases the DBus name when connected', () => {
      const node = createMockNode(true)
      node.bus.releaseName.mockImplementation((_name, cb) => cb(null))
      const done = jest.fn()

      makeSetPresence(node, text, iface)(false, done)

      expect(node.bus.releaseName).toHaveBeenCalledWith(node.serviceName, expect.any(Function))
      expect(node.presenceConnected).toBe(false)
      expect(node.status).toHaveBeenCalledWith({ fill: 'grey', shape: 'ring', text: 'Virtual battery (100) - offline' })
      expect(done).toHaveBeenCalled()
    })

    test('does not change state when releaseName errors', () => {
      const node = createMockNode(true)
      node.bus.releaseName.mockImplementation((_name, cb) => cb(new Error('bus error')))
      const done = jest.fn()

      makeSetPresence(node, text, iface)(false, done)

      expect(node.presenceConnected).toBe(true)
      expect(node.status).not.toHaveBeenCalled()
      expect(done).toHaveBeenCalled()
    })

    test('is a no-op when already disconnected', () => {
      const node = createMockNode(false)
      const done = jest.fn()

      makeSetPresence(node, text, iface)(false, done)

      expect(node.bus.releaseName).not.toHaveBeenCalled()
      expect(node.status).not.toHaveBeenCalled()
      expect(done).toHaveBeenCalled()
    })
  })

  describe('connect', () => {
    test('requests the DBus name when disconnected', () => {
      const node = createMockNode(false)
      node.bus.requestName.mockImplementation((_name, _flags, cb) => cb(null, 1))
      const done = jest.fn()

      makeSetPresence(node, text, iface)(true, done)

      expect(node.bus.requestName).toHaveBeenCalledWith(node.serviceName, 0x0, expect.any(Function))
      expect(node.presenceConnected).toBe(true)
      expect(node.status).toHaveBeenCalledWith({ fill: 'green', shape: 'dot', text: 'Virtual battery (100)' })
      expect(done).toHaveBeenCalled()
    })

    test('waits in the queue when another connection owns the name (retCode 2)', () => {
      const node = createMockNode(false)
      node.bus.requestName.mockImplementation((_name, _flags, cb) => cb(null, 2))
      const done = jest.fn()

      makeSetPresence(node, text, iface)(true, done)

      expect(node.presenceConnected).toBe(true)
      expect(node.status).toHaveBeenCalledWith({ fill: 'yellow', shape: 'ring', text: 'waiting for D-Bus name' })
      expect(node.warn).toHaveBeenCalled()
      expect(done).toHaveBeenCalledTimes(1)

      node.bus.connection.emit('message', { type: 4, interface: 'org.freedesktop.DBus', member: 'NameAcquired', body: [node.serviceName] })

      expect(node.status).toHaveBeenLastCalledWith({ fill: 'green', shape: 'dot', text: 'Virtual battery (100)' })
      expect(done).toHaveBeenCalledTimes(1)
    })

    test('stops waiting for a queued name when disconnected', () => {
      const node = createMockNode(false)
      node.bus.requestName.mockImplementation((_name, _flags, cb) => cb(null, 2))
      node.bus.releaseName.mockImplementation((_name, cb) => cb(null))
      const setPresence = makeSetPresence(node, text, iface)

      setPresence(true, jest.fn())
      setPresence(false, jest.fn())
      node.bus.connection.emit('message', { type: 4, interface: 'org.freedesktop.DBus', member: 'NameAcquired', body: [node.serviceName] })

      expect(node.presenceConnected).toBe(false)
      expect(node.status).toHaveBeenLastCalledWith({ fill: 'grey', shape: 'ring', text: 'Virtual battery (100) - offline' })
    })

    test('does not change state when requestName errors', () => {
      const node = createMockNode(false)
      node.bus.requestName.mockImplementation((_name, _flags, cb) => cb(new Error('bus error'), null))
      const done = jest.fn()

      makeSetPresence(node, text, iface)(true, done)

      expect(node.presenceConnected).toBe(false)
      expect(node.status).not.toHaveBeenCalled()
      expect(done).toHaveBeenCalled()
    })

    test('does not change state when requestName returns EXISTS (retCode 3)', () => {
      const node = createMockNode(false)
      node.bus.requestName.mockImplementation((_name, _flags, cb) => cb(null, 3))
      const done = jest.fn()

      makeSetPresence(node, text, iface)(true, done)

      expect(node.presenceConnected).toBe(false)
      expect(node.status).not.toHaveBeenCalled()
      expect(done).toHaveBeenCalled()
    })

    test('is a no-op when already connected', () => {
      const node = createMockNode(true)
      const done = jest.fn()

      makeSetPresence(node, text, iface)(true, done)

      expect(node.bus.requestName).not.toHaveBeenCalled()
      expect(node.status).not.toHaveBeenCalled()
      expect(done).toHaveBeenCalled()
    })
  })

  describe('device presence hook', () => {
    test.each([
      ['going offline', true, false, (bus) => bus.releaseName.mockImplementation((_name, cb) => cb(null))],
      ['coming back', false, true, (bus) => bus.requestName.mockImplementation((_name, _flags, cb) => cb(null, 1))]
    ])('is called with the new presence when %s', (_, from, to, succeed) => {
      const node = createMockNode(from)
      succeed(node.bus)
      const onPresenceChange = jest.fn()

      makeSetPresence(node, text, iface, onPresenceChange)(to, jest.fn())

      expect(onPresenceChange).toHaveBeenCalledWith(iface, to)
    })

    test.each([
      ['going offline', true, false, (bus) => bus.releaseName.mockImplementation((_name, cb) => cb(new Error('bus error')))],
      ['coming back', false, true, (bus) => bus.requestName.mockImplementation((_name, _flags, cb) => cb(null, 3))]
    ])('is not called when D-Bus refuses %s', (_, from, to, refuse) => {
      const node = createMockNode(from)
      refuse(node.bus)
      const onPresenceChange = jest.fn()

      makeSetPresence(node, text, iface, onPresenceChange)(to, jest.fn())

      expect(onPresenceChange).not.toHaveBeenCalled()
    })

    test('is called once when the name is queued and acquired later', () => {
      const node = createMockNode(false)
      node.bus.requestName.mockImplementation((_name, _flags, cb) => cb(null, 2))
      const onPresenceChange = jest.fn()

      makeSetPresence(node, text, iface, onPresenceChange)(true, jest.fn())
      node.bus.connection.emit('message', {
        type: 4,
        interface: 'org.freedesktop.DBus',
        member: 'NameAcquired',
        body: [node.serviceName]
      })

      expect(onPresenceChange).toHaveBeenCalledTimes(1)
      expect(onPresenceChange).toHaveBeenCalledWith(iface, true)
    })
  })
})
