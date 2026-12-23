const EventEmitter = require('events')
const dbus = require('dbus-native-victron')
const VictronDbusListener = require('../src/services/dbus-listener')

describe('VictronDbusListener', () => {
  let listener

  beforeEach(() => {
    listener = new VictronDbusListener('the-address', {})
  })

  test('initializes with correct properties', () => {
    expect(listener.address).toBe('the-address')
  })

  test('initServiceDenylist does not exclude com.victronenergy.shelly (regression)', () => {
    expect(VictronDbusListener.initServiceDenylist).not.toContain('com.victronenergy.shelly')
  })

  test('initializes com.victronenergy.logger found by listNames on connect (regression)', async () => {
    const connection = new EventEmitter()
    const fakeBus = {
      connection,
      listNames: (cb) => cb(null, ['com.victronenergy.logger', 'com.victronenergy.ble']),
      getNameOwner: (name, cb) => cb(null, `owner-of-${name}`),
      addMatch: () => {}
    }
    const createClientSpy = jest.spyOn(dbus, 'createClient').mockReturnValue(fakeBus)
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      listener._initService = jest.fn()
      listener._requestAllRoots = jest.fn().mockResolvedValue()
      const connected = listener.connect().catch(() => {})

      connection.emit('connect')

      expect(listener._initService).toHaveBeenCalledWith('owner-of-com.victronenergy.logger', 'com.victronenergy.logger')
      expect(listener._initService).not.toHaveBeenCalledWith(expect.anything(), 'com.victronenergy.ble')

      // ending the connection settles connect()'s promise
      connection.emit('end')
      await connected
    } finally {
      createClientSpy.mockRestore()
      logSpy.mockRestore()
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
  })

  describe('_initService', () => {
    beforeEach(() => {
      listener.bus = {
        invoke: jest.fn((_params, callback) => {
          setTimeout(() => {
            callback(null, [null, ['the-device-instance']])
          }, 10)
        })
      }
      listener._requestRoot = jest.fn()
    })

    test('happy path, we request the deviceInstance and store it', async () => {
      await listener._initService('the-owner', 'the-name')
      expect(listener.services['the-owner'].deviceInstance).toBe('the-device-instance')
    })

    test('service "com.victronenergy.settings" won\'t get a deviceInstance', async () => {
      await listener._initService('the-other-owner', 'com.victronenergy.settings')
      expect(listener.services['the-other-owner'].deviceInstance).toBe(null)
    })

    test('service "com.victronenergy.platform" won\'t get a deviceInstance', async () => {
      await listener._initService('the-platform-owner', 'com.victronenergy.platform')
      expect(listener.services['the-platform-owner'].deviceInstance).toBe(null)
    })

    test('service "com.victronenergy.system" won\'t get a deviceInstance', async () => {
      await listener._initService('the-system-owner', 'com.victronenergy.system')
      expect(listener.services['the-system-owner'].deviceInstance).toBe(null)
    })

    test('service "com.victronenergy.dynamicess" won\'t get a deviceInstance', async () => {
      await listener._initService('the-dynamicess-owner', 'com.victronenergy.dynamicess')
      expect(listener.services['the-dynamicess-owner'].deviceInstance).toBe(null)
    })

    test('does not throw when the service disconnects before GetValue resolves (regression)', async () => {
      let invokeCallback
      listener.bus = {
        invoke: jest.fn((_params, callback) => {
          invokeCallback = callback
        })
      }

      const initPromise = listener._initService('the-owner', 'the-name')

      // simulate NameOwnerChanged deleting the service while GetValue is still in flight
      delete listener.services['the-owner']

      invokeCallback(new Error('NoReply'), null)

      await expect(initPromise).resolves.not.toThrow()
      expect(listener.services['the-owner']).toBeUndefined()
    })
  })

  describe('_requestRoot singleton service handling', () => {
    let capturedMessages

    beforeEach(() => {
      capturedMessages = null
      listener.messageHandler = (msgs) => { capturedMessages = msgs }
      // GetItems returns /DeviceInstance: 0 plus one other path
      listener.bus = {
        invoke: jest.fn((_params, callback) => {
          callback(null, [
            ['/DeviceInstance', [['Value', ['i', [0]]]]],
            ['/Version', [['Value', ['s', ['1.0']]]]]
          ])
        })
      }
    })

    test.each([
      'com.victronenergy.platform',
      'com.victronenergy.system',
      'com.victronenergy.dynamicess'
    ])('%s uses null deviceInstance even when GetItems returns /DeviceInstance 0', async (serviceName) => {
      const service = { name: serviceName, deviceInstance: null }
      await listener._requestRoot(service)
      expect(capturedMessages).not.toBeNull()
      capturedMessages.forEach(msg => {
        expect(msg.deviceInstance).toBeNull()
      })
    })

    test('non-singleton service uses deviceInstance from GetItems data', async () => {
      const service = { name: 'com.victronenergy.battery', deviceInstance: null }
      await listener._requestRoot(service)
      expect(capturedMessages).not.toBeNull()
      capturedMessages.forEach(msg => {
        expect(msg.deviceInstance).toBe(0)
      })
    })
  })

  describe('_requestRoot does not mutate service.deviceInstance for singleton services', () => {
    beforeEach(() => {
      listener.messageHandler = () => {}
      listener.bus = {
        invoke: jest.fn((_params, callback) => {
          callback(null, [
            ['/DeviceInstance', [['Value', ['i', [0]]]]],
            ['/Version', [['Value', ['s', ['1.0']]]]]
          ])
        })
      }
    })

    test.each([
      'com.victronenergy.platform',
      'com.victronenergy.system',
      'com.victronenergy.dynamicess'
    ])('%s does not set service.deviceInstance from GetItems data', async (serviceName) => {
      const service = { name: serviceName, deviceInstance: null }
      await listener._requestRoot(service)
      expect(service.deviceInstance).toBeNull()
    })

    test('non-singleton service.deviceInstance is updated from GetItems data', async () => {
      const service = { name: 'com.victronenergy.battery', deviceInstance: null }
      await listener._requestRoot(service)
      expect(service.deviceInstance).toBe(0)
    })
  })

  describe('_signalRecieve NameOwnerChanged (service removal)', () => {
    let eventHandler

    beforeEach(() => {
      eventHandler = jest.fn()
      listener = new VictronDbusListener('the-address', { eventHandler })
    })

    test.each([
      ['com.victronenergy.heatpump.shelly_D885AC1B38F4_0', 61, ['com.victronenergy.heatpump.shelly_D885AC1B38F4_0', 'com.victronenergy.heatpump/61']],
      ['com.victronenergy.battery.ttyO1', 0, ['com.victronenergy.battery.ttyO1', 'com.victronenergy.battery/0']],
      ['com.victronenergy.settings', undefined, ['com.victronenergy.settings']]
    ])('%s losing its name owner fires DELETE for its name and cache key, and is removed from services', (name, deviceInstance, deleted) => {
      listener.services[':1.42'] = { name, deviceInstance }

      listener._signalRecieve({
        interface: 'org.freedesktop.DBus',
        member: 'NameOwnerChanged',
        body: [name, ':1.42', '']
      })

      expect(eventHandler.mock.calls).toEqual(deleted.map(service => ['DELETE', service]))
      expect(listener.services[':1.42']).toBeUndefined()
    })

    test('a service gaining a name owner fires an INITIALIZE event', () => {
      listener._initService = jest.fn()

      listener._signalRecieve({
        interface: 'org.freedesktop.DBus',
        member: 'NameOwnerChanged',
        body: ['com.victronenergy.heatpump.shelly_D885AC1B38F4_0', '', ':1.42']
      })

      expect(listener._initService).toHaveBeenCalledWith(':1.42', 'com.victronenergy.heatpump.shelly_D885AC1B38F4_0')
      expect(eventHandler).toHaveBeenCalledWith('INITIALIZE', 'com.victronenergy.heatpump.shelly_D885AC1B38F4_0')
    })
  })

  describe('_signalRecieve PropertiesChanged', () => {
    let messageHandler

    beforeEach(() => {
      messageHandler = jest.fn()
      listener = new VictronDbusListener('the-address', { messageHandler })
      listener.services[':1.31'] = { name: 'com.victronenergy.settings', deviceInstance: undefined }
    })

    // As captured from localsettings on a GX
    function propertiesChanged (value, text = value) {
      return {
        interface: 'com.victronenergy.BusItem',
        member: 'PropertiesChanged',
        sender: ':1.31',
        path: '/Settings/SystemSetup/SystemName',
        body: [[['Value', [[{ type: 's' }], [value]]], ['Text', [[{ type: 's' }], [text]]]]]
      }
    }

    test.each(['Holiday home', ''])('passes on the string value %j', (value) => {
      listener._signalRecieve(propertiesChanged(value))

      expect(messageHandler).toHaveBeenCalledWith([expect.objectContaining({
        senderName: 'com.victronenergy.settings',
        path: '/Settings/SystemSetup/SystemName',
        value
      })])
    })

    test('still drops an invalid value with an empty Text', () => {
      listener._signalRecieve(propertiesChanged([], ''))

      expect(messageHandler).not.toHaveBeenCalled()
    })
  })
})
