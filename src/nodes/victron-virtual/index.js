const fs = require('fs')
const path = require('path')
const { addVictronInterfaces, addSettings } = require('dbus-victron-virtual')
const { needsPersistedState, hasPersistedState, loadPersistedState, savePersistedState, flushPersistedState } = require('../persist')
const dbus = require('dbus-native-victron')
const debug = require('debug')('victron-virtual')
const debugInput = require('debug')('victron-virtual:input')
const debugConnection = require('debug')('victron-virtual:connection')
const {
  DEBOUNCE_DELAY_MS
} = require('../victron-virtual-constants')
const { validateVirtualDevicePayload, validateLightControls, debounce, refuseRemoteClient } = require('../../services/utils')
const { handleSwitchOutputs } = require('../../services/virtual-switch')
const { filterInactiveVirtualDevices, getDeployedDbusIds } = require('../../services/virtual-device-cleanup')
const { makeSetPresence, editorOutputCount } = require('./helpers')
const { enablePowerGuardSupport, powerGuardPayload, refusedPowerGuardInput } = require('./powerguard-support')
const { sanitizeIdForDbus, registerInputHandler, flushPendingInputs, createDebouncedSetters, getPersistedChangedProps, requestServiceName, WAITING_FOR_NAME_STATUS, waitingForNameWarning } = require('../victron-virtual-dbus-helpers')

const acloadModule = require('./device-type/acload')
const batteryModule = require('./device-type/battery')
const dcloadModule = require('./device-type/dcload')
const evModule = require('./device-type/ev')
const generatorModule = require('./device-type/generator')
const gpsModule = require('./device-type/gps')
const gridModule = require('./device-type/grid')
const meteoModule = require('./device-type/meteo')
const motordriveModule = require('./device-type/motordrive')
const pvinverterModule = require('./device-type/pvinverter')
const switchModule = require('./device-type/switch')
const tankModule = require('./device-type/tank')
const temperatureModule = require('./device-type/temperature')

const properties = {
  acload: acloadModule.properties,
  battery: batteryModule.properties,
  dcload: dcloadModule.properties,
  ev: evModule.properties,
  temperature: temperatureModule.properties,
  genset: generatorModule.properties.genset,
  dcgenset: generatorModule.properties.dcgenset,
  grid: gridModule.properties,
  pvinverter: pvinverterModule.properties,
  meteo: meteoModule.properties,
  motordrive: motordriveModule.properties,
  switch: switchModule.properties,
  tank: tankModule.properties,
  gps: gpsModule.properties
}

// Keyed by config.device value
const deviceModules = {
  acload: acloadModule,
  battery: batteryModule,
  dcload: dcloadModule,
  ev: evModule,
  generator: generatorModule,
  gps: gpsModule,
  grid: gridModule,
  meteo: meteoModule,
  motordrive: motordriveModule,
  'e-drive': motordriveModule,
  pvinverter: pvinverterModule,
  switch: switchModule,
  tank: tankModule,
  temperature: temperatureModule
}

const DEVICE_TYPES = [
  { value: 'acload', label: 'AC Load' },
  { value: 'battery', label: 'Battery' },
  { value: 'dcload', label: 'DC Load' },
  { value: 'e-drive', label: 'E-drive' },
  { value: 'ev', label: 'Electric Vehicle' },
  { value: 'generator', label: 'Generator' },
  { value: 'gps', label: 'GPS' },
  { value: 'grid', label: 'Grid meter' },
  { value: 'meteo', label: 'Meteo' },
  { value: 'pvinverter', label: 'PV inverter' },
  { value: 'tank', label: 'Tank sensor' },
  { value: 'temperature', label: 'Temperature sensor' }
]

// Kept working for already-deployed nodes, but not offered for new ones. Still included in
// DEVICE_TYPES (flagged legacyOnly) rather than omitted entirely, so the editor can still
// resolve/display the correct option for an existing node using one of these - see the
// legacyOnly filtering in victron-virtual.html's oneditprepare.
const LEGACY_ONLY_DEVICE_TYPES = new Set(['energymeter'])

const registeredModules = new Set(Object.keys(deviceModules))
try {
  fs.readdirSync(path.join(__dirname, 'device-type'))
    .filter(f => f.endsWith('.js'))
    .map(f => path.basename(f, '.js'))
    .filter(name => !registeredModules.has(name))
    .forEach(name => {
      try {
        const mod = require(path.join(__dirname, 'device-type', name))
        deviceModules[name] = mod
        properties[name] = mod.properties
        const legacyOnly = LEGACY_ONLY_DEVICE_TYPES.has(name)
        const label = mod.label || (name.charAt(0).toUpperCase() + name.slice(1))
        DEVICE_TYPES.push({ value: name, label, legacyOnly })
        debug(legacyOnly
          ? `Loaded legacy-only virtual device type: ${name} (not advertised for new nodes)`
          : `Loaded virtual device type: ${name} (${label})`)
      } catch (err) {
        console.error(`Failed to load virtual device type "${name}":`, err)
      }
    })
} catch (err) {
  console.error('Failed to load virtual device types:', err)
}

DEVICE_TYPES.sort((a, b) => a.label.localeCompare(b.label))

// Annotates DEVICE_TYPES with capability flags declared by each module (e.g. supportsS2), so the
// editor can generalize S2-support UI/output wiring without hardcoding device names.
function annotateDeviceTypesWithCapabilities (deviceTypes, modules) {
  deviceTypes.forEach(dt => {
    dt.supportsS2 = modules[dt.value]?.supportsS2 === true
    dt.powerGuardDirections = modules[dt.value]?.powerGuardDirections ?? []
  })
  return deviceTypes
}
annotateDeviceTypesWithCapabilities(DEVICE_TYPES, deviceModules)

function getActualDeviceType (type, subtype) {
  if (type === 'generator') return subtype === 'dc' ? 'dcgenset' : 'genset'
  if (type === 'e-drive') return 'motordrive'
  return type
}

function getIfaceDesc (actualDev, config) {
  if (!properties[actualDev]) {
    return {}
  }

  const result = {}

  let deviceProperties = properties[actualDev]
  if (typeof properties[actualDev] === 'function') {
    deviceProperties = properties[actualDev](config)
  }

  // Deep copy the properties, including format functions
  for (const [key, value] of Object.entries(deviceProperties)) {
    result[key] = { ...value }
    if (typeof value.format === 'function') {
      result[key].format = value.format
    }
  }

  result.DeviceInstance = { type: 'i' }
  result.CustomName = { type: 's', persist: true }
  result.Serial = { type: 's', persist: true }

  return result
}

function getIface (actualDev, config) {
  const result = {
    emit: function () {
    }
  }

  if (!properties[actualDev]) {
    return result
  }

  const ifaceProperties = typeof properties[actualDev] === 'function' ? properties[actualDev](config) : properties[actualDev]

  for (const key in ifaceProperties) {
    const propertyValue = ifaceProperties[key]

    if (propertyValue.value !== undefined) {
      result[key] = propertyValue.value
    } else {
      switch (propertyValue.type) {
        case 's':
          result[key] = '-'
          break
        default:
          result[key] = null
      }
    }
  }

  return result
}

function deviceTypesHandler (_req, res) {
  res.json(DEVICE_TYPES)
}

module.exports = function (RED) {
  // httpAdmin for the editor's relative URLs (#576)
  RED.httpAdmin.get('/victron/virtual-device-types', deviceTypesHandler)

  // Shared state across all instances
  let hasRunOnce = false
  let globalTimeoutHandle = null
  const nodeInstances = new Set()
  // PowerGuard writes the limits only when they change. A node on the PowerGuard output that a
  // deploy restarted, also one behind a junction or link node, would wait minutes for them, so send
  // the state after every deploy. A node that the deploy set up sends it itself.
  RED.events.on('flows:started', () => nodeInstances.forEach(node => node.sendPowerGuardState?.()))

  function VictronVirtualNode (config) {
    RED.nodes.createNode(this, config)
    const node = this
    if (refuseRemoteClient(RED, node, config)) return

    node.lastSentValues = {}

    function stopDeviceTimer () {
      node.stopDeviceTimer?.()
      node.stopDeviceTimer = null
    }

    const address = process.env.NODE_RED_DBUS_ADDRESS
      ? process.env.NODE_RED_DBUS_ADDRESS.split(':')
      : null
    if (address && address.length === 2) {
      this.address = `tcp:host=${address[0]},port=${address[1]}`
    }

    node.retryOnConnectionEnd = true
    node.presenceConnected = false

    // For a reconnect or a rewire. Inputs wait for the new setup. The old setup, even one still
    // running, must not touch the node.
    function replaceSetup () {
      node._setupGeneration = (node._setupGeneration || 0) + 1
      node.cancelNameWait?.()
      node.setupError = null
      node.sendPowerGuardState = null
      node.pendingCallsToSetValuesLocally ??= []
    }

    // PowerGuard gets the last output. Without it, or without wires on it, the flow never gets the
    // limits, so PowerGuard must not see the device as controllable. A "Modified Nodes" deploy only
    // rewires a node whose wires changed, so set the device up again when that output gains or
    // loses them.
    const powerGuardEnabled = deviceModules[config.device]?.powerGuardDirections?.some(direction => config[`powerguard_${direction}`])
    const powerGuardOutput = Number(config.outputs) - 1
    const hasPowerGuardOutput = powerGuardEnabled && Number(config.outputs) === editorOutputCount(config, deviceModules[config.device])
    const powerGuardOutputWired = () => hasPowerGuardOutput && node.wires?.[powerGuardOutput]?.length > 0
    const updateWires = node.updateWires
    node.updateWires = function (wires) {
      const wasWired = powerGuardOutputWired()
      updateWires.call(node, wires)
      if (powerGuardOutputWired() !== wasWired) {
        // An ending connection does not answer, so close must not wait for it to release the name
        node.connected = false
        replaceSetup()
        node.bus?.connection.end()
      }
    }

    const { applyInput } = createDebouncedSetters(node, debounce, DEBOUNCE_DELAY_MS)

    function handleInput (msg, done) {
      if (node.setupError) return done(node.setupError)
      // S2 signal messages are internal control - never pass through to any output
      if (msg.payload && msg.payload.s2Signal !== undefined) {
        // Fall through to s2Signal handler below
      } else {
        // Send passthrough message FIRST, before any validation
        const userSetConnected = msg.connected !== undefined
        if (!userSetConnected) {
          msg.connected = node.presenceConnected
        }
        const outputs = [msg]
        // Fill remaining outputs with null
        for (let i = 1; i < config.outputs; i++) {
          outputs.push(null)
        }
        node.send(outputs)

        if (userSetConnected) {
          node.setPresence(!!msg.connected, done)
          return
        }
      }

      // Now do validation with more helpful messages
      if (!msg || !msg.payload) {
        node.warn('Received message without payload. Expected: JavaScript object with at least one property/value.')
        node.status({
          fill: 'yellow',
          shape: 'ring',
          text: 'No payload - expected JSON object'
        })
        done()
        return
      }

      const validation = validateVirtualDevicePayload(msg.payload)
      if (!validation.valid) {
        node.warn(validation.error)
        node.status({
          fill: 'yellow',
          shape: 'ring',
          text: validation.invalidKeys
            ? `Invalid value types for: ${validation.invalidKeys.join(', ')}`
            : 'Invalid payload'
        })
        done()
        return
      }

      const refusedKeys = refusedPowerGuardInput(msg.payload, node.ifaceDesc?.properties ?? {})
      if (refusedKeys.length > 0) {
        node.warn(`Refused ${refusedKeys.join(', ')}: the flow can only write the PowerGuard paths of an enabled direction, Active as an integer and limits from -1.`)
        node.status({ fill: 'yellow', shape: 'ring', text: 'Refused PowerGuard values' })
        done()
        return
      }

      if (msg.payload['SwitchableOutput/output_1/LightControls']) {
        const lightControlsValidation = validateLightControls(msg.payload['SwitchableOutput/output_1/LightControls'])
        if (!lightControlsValidation.valid) {
          node.warn(lightControlsValidation.error)
          node.status({
            fill: 'yellow',
            shape: 'ring',
            text: 'Invalid LightControls values'
          })
          done()
          return
        }
      }

      function failAndDone (text, done) {
        node.status({
          fill: 'red',
          shape: 'dot',
          text
        })
        return done()
      }

      function successAndDone (text, done) {
        node.status({
          fill: 'green',
          shape: 'dot',
          text
        })
        return done()
      }

      if (msg.payload.s2Signal !== undefined) {
        switch (msg.payload.s2Signal) {
          case 'Message':
            if (!msg.payload.message) {
              return failAndDone('s2Signal "Message" requires message', done)
            }
            node.emitS2Signal(msg.payload.s2Signal, [JSON.stringify(msg.payload.message)])
            return successAndDone('Sent s2Signal "Message"', done)
          case 'Disconnect':
            if (!msg.payload.reason) {
              return failAndDone('s2Signal "Disconnect" requires reason', done)
            }
            node.emitS2Signal(msg.payload.s2Signal, [msg.payload.reason])
            return successAndDone('Sent s2Signal "Disconnect"', done)
          case 'PowerMeasurementStart': {
            node._s2PowerMeasurementActive = true
            node._s2PowerMeasurementCemId = msg.cemId
            // Emit current values immediately so the CEM doesn't wait for the first change
            const measurementProps = node.ifaceDesc && node.ifaceDesc.__s2PowerMeasurementProps
            if (measurementProps && node.iface) {
              const values = Object.entries(measurementProps)
                .filter(([pName]) => node.iface[pName] !== null && node.iface[pName] !== undefined)
                .map(([pName, commodityQuantity]) => ({ commodity_quantity: commodityQuantity, value: node.iface[pName] }))
              if (values.length > 0) {
                node.send([null, {
                  payload: {
                    command: 'PowerMeasurement',
                    cemId: node._s2PowerMeasurementCemId,
                    values
                  }
                }])
              }
            }
            return successAndDone('Power measurement started', done)
          }
          case 'PowerMeasurementStop':
            node._s2PowerMeasurementActive = false
            node._s2PowerMeasurementCemId = null
            return successAndDone('Power measurement stopped', done)
          default:
            return failAndDone(`s2Signal "${msg.payload.s2Signal}" not implemented`, done)
        }
      }

      try {
        debugInput(`Setting values locally for node ${node.id}:`, msg.payload)

        applyInput(msg.payload)

        const pathCount = Object.keys(msg.payload).length
        const pathWord = pathCount === 1 ? 'path' : 'paths'

        node.status({
          fill: 'green',
          shape: 'dot',
          text: `Updated ${pathCount} ${pathWord} for ${config.device} (${node.iface.DeviceInstance})`
        })
        done()
      } catch (err) {
        node.error(`Failed to set values: ${err.message}. Expected: JavaScript object with at least one property/value.`, msg)
        node.status({
          fill: 'red',
          shape: 'dot',
          text: `Failed: ${err.message}`
        })
        done(err)
      }
    }

    registerInputHandler(node, debugInput, handleInput)

    function instantiateDbus (self) {
      debug('instantiateDbus called for node', self.id, nodeInstances)
      // Connect to the dbus
      if (self.address) {
        debug(`Connecting to TCP address ${self.address}.`)
        self.bus = dbus.createClient({
          busAddress: self.address,
          authMethods: ['ANONYMOUS']
        }, (err, _) => {
          if (err) {
            console.error(`Failed to create DBus client for address ${self.address}:`, err)
          } else {
            debug(`Successfully created DBus client for address ${self.address}`)
          }
        })
      } else {
        self.bus = process.env.DBUS_SESSION_BUS_ADDRESS
          ? dbus.sessionBus({}, (err) => {
            if (err) {
              console.error('Failed to connect to DBus session bus:', err)
            } else {
              console.log('Successfully connected to DBus session bus')
            }
          })
          : dbus.systemBus({}, (err) => {
            if (err) {
              console.error('Failed to connect to DBus system bus:', err)
            } else {
              console.log('Successfully connected to DBus system bus')
            }
          })
      }
      if (!self.bus) {
        node.warn(
          'Could not connect to the DBus session bus.'
        )
        node.status({
          color: 'red',
          shape: 'dot',
          text: 'Could not connect to the DBus session bus.'
        })
        return
      }

      const actualDeviceType = getActualDeviceType(config.device, config.generator_type)
      const dbusServiceType = deviceModules[config.device]?.getServiceType?.(config) ?? actualDeviceType
      const onPropertiesChanged = deviceModules[config.device]?.onPropertiesChanged

      const dbusId = sanitizeIdForDbus(self.id)
      const serviceName = `com.victronenergy.${dbusServiceType}.virtual_${dbusId}`
      const interfaceName = serviceName
      const objectPath = `/${serviceName.replace(/\./g, '/')}`

      let retrying = false

      function retryConnectionDelayed () {
        if (retrying) {
          debugConnection('Already retrying DBus connection, skipping this retry.')
          return
        }
        retrying = true
        replaceSetup()
        new Promise(resolve => setTimeout(resolve, 1000)).then(() => {
          if (node._closed) return
          debug('Retrying DBus connection...')
          instantiateDbus(self)
        }).finally(() => {
          retrying = false
        })
      }

      self.bus.connection.on('connect', () => {
        debugConnection('DBus connection established for interface', interfaceName)
        self.connected = true
      })

      self.bus.connection.on('end', () => {
        self.connected = false
        stopDeviceTimer()
        node.status({
          color: 'red',
          shape: 'dot',
          text: 'DBus connection closed'
        })
        debugConnection('DBus connection closed, retrying...')
        if (self.retryOnConnectionEnd) {
          retryConnectionDelayed()
        } else {
          debug('Not retrying DBus connection, as retryOnConnectionEnd is false.', interfaceName)
        }
      })

      self.bus.connection.on('error', (err) => {
        console.error(`DBus error: ${err}`)
        debugConnection('DBus connection error:', err)
        stopDeviceTimer()
        node.status({
          color: 'red',
          shape: 'dot',
          text: 'DBus error'
        })
        retryConnectionDelayed()
      })

      if (!config.device || config.device === '') {
        node.warn(
          'No device configured'
        )
        node.status({
          color: 'red',
          shape: 'dot',
          text: 'No device configured'
        })
        return
      }

      async function callAddSettingsWithRetry (bus, settings, maxRetries = 10) {
        for (let attempt = 0; attempt < maxRetries; attempt++) {
          try {
            const result = await addSettings(bus, settings)
            return result
          } catch (error) {
            let errorMessage = ''
            if (Array.isArray(error)) {
              errorMessage = error.join(', ')
            } else if (error && error.message) {
              errorMessage = error.message
            } else {
              errorMessage = String(error)
            }
            const isServiceUnavailable =
              errorMessage.includes('org.freedesktop.DBus.Error.ServiceUnknown') ||
              errorMessage.includes('com.victronenergy.settings') ||
              errorMessage.includes('No such service') ||
              errorMessage.includes('was not provided by any .service files')

            if (!isServiceUnavailable || attempt === maxRetries - 1) {
              throw error
            }

            const delay = Math.min(1000 * Math.pow(2, attempt), 10000) // Exponential backoff, max 10s
            debug(`Settings service unavailable, retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})`)
            await new Promise(resolve => setTimeout(resolve, delay))
          }
        }
      }

      // An older setup can still be waiting; it must see that it was replaced
      const setupGeneration = node._setupGeneration
      const isReplaced = () => node._closed || setupGeneration !== node._setupGeneration

      async function proceed (usedBus) {
        // A reconnect replaces the interface, so stop the old timer before the first
        // await: setup can fail or the node can close while it waits
        stopDeviceTimer()
        // The new interface loads the persisted state: write the old one's throttled changes first
        if (node.iface && node.ifaceDesc) flushPersistedState(RED, node.id, node.iface, node.ifaceDesc)

        // First, we need to create our interface description (here we will only expose method calls)
        const ifaceDesc = {
          name: interfaceName,
          methods: {
          },
          properties: getIfaceDesc(actualDeviceType, config),
          signals: {
          }
        }

        const moduleProductType = deviceModules[config.device]?.productType
        if (moduleProductType) {
          ifaceDesc.productType = typeof moduleProductType === 'function' ? moduleProductType(config) : moduleProductType
        }

        // Then we need to create the interface implementation (with actual functions)
        const iface = getIface(actualDeviceType, config)

        iface.Status = 0
        iface.Serial = node.id || '-'

        let text = `Virtual ${config.device}`

        // Device-specific configuration
        const deviceModule = deviceModules[config.device]
        if (deviceModule) {
          const result = deviceModule.initialize(config, ifaceDesc, iface, node)
          if (result != null) {
            text = result
          }
        }

        const powerGuardUsable = powerGuardOutputWired()
        const powerGuardPaths = powerGuardUsable
          ? enablePowerGuardSupport({ config, directions: deviceModule.powerGuardDirections, ifaceDesc, iface, previousIface: node.iface })
          : {}
        if (powerGuardEnabled && !powerGuardUsable && !node.warnedNoPowerGuardOutput) {
          node.warn('PowerGuard is enabled, but the node has no PowerGuard output with wires, so PowerGuard cannot control it. Open the node, press Done and wire its last output.')
        }
        node.warnedNoPowerGuardOutput = powerGuardEnabled && !powerGuardUsable
        const sendPowerGuardState = (connected = node.presenceConnected) => {
          // A write can still reach the interface of a setup that a reconnect or rewire replaced.
          // The new setup takes over its limits and tells the flow.
          if (isReplaced()) return
          // From the first message on, so a deploy cannot tell the flow that a start_disconnected
          // device is online before it went offline
          node.sendPowerGuardState = sendPowerGuardState
          node.send([...Array(powerGuardOutput).fill(null),
            { topic: 'PowerGuard', connected, payload: powerGuardPayload(powerGuardPaths, iface) }])
        }

        if (hasPersistedState(RED, self.id)) {
          debug(`Virtual device ${config.device} (${self.id}) has persisted state, loading it.`)
          await loadPersistedState(RED, self.id, iface, ifaceDesc)
        } else if (needsPersistedState(ifaceDesc)) {
          debug(`Virtual device ${config.device} (${self.id}) needs persisted state, but no state found. Initializing with defaults.`)
          await savePersistedState(RED, self.id, iface, ifaceDesc)
        }

        // First we use addSettings to claim a deviceInstance
        const settingsResult = await callAddSettingsWithRetry(usedBus, [
          {
            path: `/Settings/Devices/virtual_${dbusId}/ClassAndVrmInstance`,
            default: `${dbusServiceType}:100`,
            type: 's'
          }
        ])

        // It looks like there are a few possibilities here:
        // 1. We claimed this deviceInstance before, and we get the same one
        // 2. a. The deviceInstance is already taken, and we get a new one
        // 2. b. The deviceInstance is not taken, and we get the one we requested
        const getDeviceInstance = (result) => {
          try {
            const firstValue = result?.[0]?.[2]?.[1]?.[1]?.[0]?.split(':')[1]
            if (firstValue != null) {
              const number = Number(firstValue)
              if (!isNaN(number)) {
                return number
              }
            }
          } catch (e) {
          }

          try {
            const fallbackValue = result?.[1]?.[0]?.split(':')[1]
            if (fallbackValue != null) {
              const number = Number(fallbackValue)
              if (!isNaN(number)) {
                return number
              }
            }
          } catch (e) {
          }

          console.warn('Failed to extract valid DeviceInstance from settings result')
          return null
        }
        iface.DeviceInstance = getDeviceInstance(settingsResult)

        // Migrate legacy ClassAndVrmInstance values ('generator', 'e-drive') to the correct
        // D-Bus type. AddSettings only sets defaults so existing values are never overwritten
        // automatically — we need an explicit SetValue to fix them.
        const currentClassAndVrmInstance = settingsResult?.[0]?.[2]?.[1]?.[1]?.[0] || settingsResult?.[1]?.[0]
        if (currentClassAndVrmInstance) {
          const parts = currentClassAndVrmInstance.split(':')
          const currentClass = parts[0]
          const vrmInstance = parts[1]
          if (currentClass !== dbusServiceType && !vrmInstance) {
            throw new Error(`Invalid ClassAndVrmInstance value: ${currentClassAndVrmInstance}`)
          }
          if (currentClass !== dbusServiceType) {
            const newValue = `${dbusServiceType}:${vrmInstance}`
            const migrationSucceeded = await new Promise(resolve => {
              usedBus.invoke({
                path: `/Settings/Devices/virtual_${dbusId}/ClassAndVrmInstance`,
                destination: 'com.victronenergy.settings',
                interface: 'com.victronenergy.BusItem',
                member: 'SetValue',
                body: [['s', newValue]],
                signature: 'v'
              }, (err) => {
                if (err) {
                  debug(`Failed to migrate ClassAndVrmInstance: ${err}`)
                  resolve(false)
                } else {
                  debug(`Migrated ClassAndVrmInstance from ${currentClassAndVrmInstance} to ${newValue}`)
                  resolve(true)
                }
              })
            })
            if (migrationSucceeded) {
              // Re-read the actual assigned value — localsettings may have reassigned
              // the VRM instance if the target class already had a conflict.
              try {
                const updatedResult = await callAddSettingsWithRetry(usedBus, [{
                  path: `/Settings/Devices/virtual_${dbusId}/ClassAndVrmInstance`,
                  default: `${actualDeviceType}:${vrmInstance}`,
                  type: 's'
                }])
                iface.DeviceInstance = getDeviceInstance(updatedResult)
                debug(`DeviceInstance after migration: ${iface.DeviceInstance}`)
              } catch (err) {
                debug(`Failed to read back ClassAndVrmInstance after migration: ${err}`)
              }
            }
          }
        }

        iface.CustomName = config.name || `Virtual ${config.device}`

        if (iface.deviceInstance === null) {
          return // Exit early if we couldn't get a valid device instance
        }

        if (isReplaced()) {
          debugConnection('Dropping a setup that a reconnect or close replaced')
          return
        }

        node.iface = iface
        node.ifaceDesc = ifaceDesc

        // Now we need to actually export our interface on our object
        usedBus.exportInterface(iface, objectPath, ifaceDesc)

        // Set now so close releases the name, or leaves the queue for it
        node.serviceName = serviceName
        // A release in flight can still answer after a rewire replaced this setup
        const onPresenceChange = (instance, connected) => {
          if (isReplaced()) return
          deviceModule?.onPresenceChange?.(instance, connected)
          if (powerGuardUsable) sendPowerGuardState(connected)
        }
        // setPresence also stops waiting for a queued name before it releases it
        const goOfflineAtStart = () => {
          node.setPresence(false, () => {
            if (isReplaced()) return
            if (node.presenceConnected) {
              node.warn(`${text} could not start disconnected, it stays online`)
              if (powerGuardUsable) sendPowerGuardState()
            }
            flushPendingInputs(node, handleInput)
          })
        }
        node.cancelNameWait = requestServiceName(usedBus, serviceName, {
          onAcquired: () => {
            debug(`Acquired service name "${serviceName}"`)
            if (config.start_disconnected) {
              goOfflineAtStart()
              return
            }
            if (node.waitingForName) {
              node.waitingForName = false
              node.status({ fill: 'green', shape: 'dot', text: `${text} (${iface.DeviceInstance})` })
            }
          },
          onQueued: () => {
            if (config.start_disconnected) {
              goOfflineAtStart()
              return
            }
            node.waitingForName = true
            node.warn(waitingForNameWarning(serviceName))
            node.status(WAITING_FOR_NAME_STATUS)
          },
          onError: (err) => {
            node.warn(`Could not request service name "${serviceName}" for ${config.device}: ${err.message}`)
            node.status({ fill: 'red', shape: 'dot', text: err.message })
            if (config.start_disconnected) {
              // Never on the bus, as asked: offline, so msg.connected true requests the name again
              node.presenceConnected = false
              onPresenceChange(iface, false)
              flushPendingInputs(node, handleInput)
            }
          }
        })

        // TODO: S2: Should we rename this?
        // We need to add a emitCallbackS2 for S2-related property changes
        // to be able to react to imocoming connection requests and messages.

        function emitCallback (event, data) {
          // we could use node.context().set('bla', 42) to set (and get) state, but state disappears on redeploy
          // for global context: node.context().global.set('bla', 43)
          if (event !== 'ItemsChanged') {
            return
          }

          const propName = data[0][0].substring(1) // Remove the leading slash
          const propValue = data[0][1][0][1][1]

          // check if we need to persist any of the changed properties
          getPersistedChangedProps(data, ifaceDesc).forEach(persistedPropName => {
            savePersistedState(RED, self.id, iface, ifaceDesc, persistedPropName).catch(err => {
              console.error(`Failed to persist state for ${persistedPropName}:`, err)
            })
          })

          // Legacy support: Handle outputs for existing Virtual Device (switch) nodes
          if (config.device === 'switch') {
            handleSwitchOutputs(config, node, propName, propValue)
          }

          // S2 power measurement: when any tracked property changes, emit a snapshot of all tracked
          // values. Check every item: calculated values (e.g. energy) can come before the power.
          const measuredPropChanged = ifaceDesc.__s2PowerMeasurementProps && data.some(([path, fields]) =>
            ifaceDesc.__s2PowerMeasurementProps[path.substring(1)] !== undefined && fields[0][1][1] != null)
          if (node._s2PowerMeasurementActive && measuredPropChanged) {
            const values = Object.entries(ifaceDesc.__s2PowerMeasurementProps)
              .filter(([pName]) => iface[pName] !== null && iface[pName] !== undefined)
              .map(([pName, commodityQuantity]) => ({ commodity_quantity: commodityQuantity, value: iface[pName] }))
            if (values.length > 0) {
              node.send([null, {
                payload: {
                  command: 'PowerMeasurement',
                  cemId: node._s2PowerMeasurementCemId,
                  values
                }
              }])
            }
          }

          // The flow applies the limits, so it gets every write, also of a value that did not change,
          // and also the flow's own writes. During setup it waits: the setup sends the state once it
          // knows whether a start_disconnected device went offline.
          if (!node.pendingCallsToSetValuesLocally && data.some(([path]) => path.startsWith('/PowerGuard/'))) {
            sendPowerGuardState()
          }
        }

        // Then we can add the required Victron interfaces, and receive some functions to use
        const {
          removeSettings,
          getValue,
          setValuesLocally,
          emitS2Signal
        } = addVictronInterfaces(usedBus, ifaceDesc, iface, /* add_defaults */ true, emitCallback,
          /* onPropertiesChanged */ function ({ changes, instance }) {
            if (typeof onPropertiesChanged === 'function') {
              /**
               * We wrap onPropertiesChanged, so that we can pass the config as well.
              */
              return onPropertiesChanged({ changes, instance, config })
            } else {
              return changes
            }
          }
        )

        node.setValuesLocally = setValuesLocally
        node.emitS2Signal = emitS2Signal

        node.stopDeviceTimer = deviceModule?.startTimer?.({ node, instance: iface, config }) ?? null

        node.setPresence = makeSetPresence(node, text, iface, onPresenceChange, isReplaced)

        node.removeSettings = removeSettings

        node.presenceConnected = true
        node.status({
          fill: 'green',
          shape: 'dot',
          text: `${text} (${iface.DeviceInstance})`
        })

        // Tell the flow the limits of the new setup. Starting disconnected does so, and applies the
        // inputs that arrived during setup, once it is clear whether the device went offline.
        if (!config.start_disconnected) {
          if (powerGuardUsable) sendPowerGuardState()
          flushPendingInputs(node, handleInput)
        }

        nodeInstances.add(node)

        if (!hasRunOnce && globalTimeoutHandle === null) {
          globalTimeoutHandle = setTimeout(async function () {
            debug('Checking for old virtual devices')
            const getValueResult = await getValue({
              path: '/Settings/Devices',
              interface: 'com.victronenergy.BusItem',
              destination: 'com.victronenergy.settings'
            })

            if (getValueResult && getValueResult[1] && Array.isArray(getValueResult[1])) {
              const deviceEntries = getValueResult[1][0]

              // Get all active DBus services to check which virtual devices are actually active
              const activeServices = await new Promise((resolve, reject) => {
                usedBus.listNames((error, services) => {
                  if (error) {
                    console.error('Error listing DBus services:', error)
                    resolve([])
                  } else {
                    resolve(services || [])
                  }
                })
              })

              debug('Active DBus services:', activeServices)

              // Only remove devices that are not active on DBus
              const devicesToRemove = filterInactiveVirtualDevices(deviceEntries, activeServices, getDeployedDbusIds(RED))

              debug('Virtual devices to remove (no active nodes):', devicesToRemove)

              // Remove settings for each inactive virtual device
              if (devicesToRemove.length > 0 && removeSettings) {
                // Try removing each device individually to better handle errors
                for (const device of devicesToRemove) {
                  const path = `/Settings/Devices/${device}/ClassAndVrmInstance`
                  debug('Attempting to remove:', path)

                  try {
                    const result = await removeSettings([{ path: `/Settings/Devices/${device}/ClassAndVrmInstance` }])
                    debug('Remove result for', path, ':', result)
                  } catch (err) {
                    console.error('Error removing', path, ':', err)
                  }
                }
              }
            }

            hasRunOnce = true
            globalTimeoutHandle = null
          }, 10000)
        }
      }
      proceed(self.bus).catch(error => {
        console.error('Error in virtual device setup:', error)
        if (isReplaced()) return

        node.status({
          color: 'red',
          shape: 'dot',
          text: `Setup failed: ${error.message || 'Unknown error'}`
        })

        node.error('Virtual device setup failed', error)
        // No retry follows, and the device of an earlier setup went with its connection
        node.setupError = error
        flushPendingInputs(node, handleInput)
      })
    }

    instantiateDbus(this)

    node.on('close', function (done) {
      nodeInstances.delete(node)
      node._closed = true
      if (node.cancelNameWait) node.cancelNameWait()
      stopDeviceTimer()
      // No setup comes for the inputs still queued
      node.pendingCallsToSetValuesLocally?.forEach(([, done]) => done())
      node.pendingCallsToSetValuesLocally = null

      // Release the DBus service name before closing connection
      // This prevents the service from remaining registered after node deletion
      // An ended connection has lost its name already and would not answer
      if (node.serviceName && this.bus && this.bus.invoke && node.connected !== false) {
        debug(`Releasing DBus service name: ${node.serviceName}`)
        this.bus.releaseName(node.serviceName, (err, result) => {
          if (err) {
            console.error(`Error releasing service name ${node.serviceName}:`, err)
          } else {
            // 1 = DBUS_RELEASE_NAME_REPLY_RELEASED (success)
            // 2 = DBUS_RELEASE_NAME_REPLY_NON_EXISTENT (already released)
            // 3 = DBUS_RELEASE_NAME_REPLY_NOT_OWNER (not owner)
            debug(`Released service name ${node.serviceName}, code: ${result}`)
          }

          // Continue with connection cleanup after release attempt
          finishClose()
        })
      } else {
        // No service name to release, proceed directly
        finishClose()
      }

      function finishClose () {
        if (node.iface && node.ifaceDesc) {
          flushPersistedState(RED, node.id, node.iface, node.ifaceDesc)
        }

        // TODO: previously, we called end() on the connection only if no nodeInstances
        // were left. Calling end() here resolves an issue with the VictronDbusListener
        // not responding to ItemsChanged signals any more after a redeploy here:
        // https://github.com/victronenergy/node-red-contrib-victron/blob/5626b44b426a3ab1c7d9a6a2d36f035f72d9faa2/src/services/dbus-listener.js#L309
        node.retryOnConnectionEnd = false
        node.bus.connection.end()

        // If this was the last instance and the timeout is still pending
        if (nodeInstances.size === 0) {
          if (globalTimeoutHandle) {
            clearTimeout(globalTimeoutHandle)
            globalTimeoutHandle = null
          }
          hasRunOnce = false
        }

        done()
      }
    })
  }

  RED.nodes.registerType('victron-virtual', VictronVirtualNode)
}

// Exported for direct unit testing without needing a full RED/D-Bus mock.
module.exports.annotateDeviceTypesWithCapabilities = annotateDeviceTypesWithCapabilities
module.exports.DEVICE_TYPES = DEVICE_TYPES
module.exports.deviceModules = deviceModules
