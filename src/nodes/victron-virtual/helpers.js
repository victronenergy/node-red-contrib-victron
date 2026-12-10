const { requestServiceName, WAITING_FOR_NAME_STATUS, waitingForNameWarning } = require('../victron-virtual-dbus-helpers')

/**
 * Creates a setPresence function for a virtual device node.
 * @param {object} node - The Node-RED node (must have bus, serviceName, presenceConnected, status)
 * @param {string} text - Device display label
 * @param {object} iface - Device interface (must have DeviceInstance)
 * @param {Function} [onPresenceChange] - Device module hook, called with (iface, connected) when presence changes
 * @returns {Function} setPresence(connected, onDone)
 */
function makeSetPresence (node, text, iface, onPresenceChange) {
  return function setPresence (connected, onDone) {
    const statusText = `${text} (${iface.DeviceInstance})`
    if (connected && !node.presenceConnected) {
      let finished = false
      const finish = () => {
        if (!finished) {
          finished = true
          onDone()
        }
      }
      node.cancelNameWait = requestServiceName(node.bus, node.serviceName, {
        onAcquired: () => {
          // Already connected when the name was queued for first
          if (!node.presenceConnected) onPresenceChange?.(iface, true)
          node.presenceConnected = true
          node.waitingForName = false
          node.status({ fill: 'green', shape: 'dot', text: statusText })
          finish()
        },
        onQueued: () => {
          // Counts as connected: the bus hands over the name once the current owner is gone
          onPresenceChange?.(iface, true)
          node.presenceConnected = true
          node.waitingForName = true
          if (node.warn) node.warn(waitingForNameWarning(node.serviceName))
          node.status(WAITING_FOR_NAME_STATUS)
          finish()
        },
        onError: finish
      })
    } else if (!connected && node.presenceConnected) {
      if (node.cancelNameWait) node.cancelNameWait()
      node.bus.releaseName(node.serviceName, (err) => {
        if (!err) {
          node.presenceConnected = false
          node.waitingForName = false
          onPresenceChange?.(iface, false)
          node.status({ fill: 'grey', shape: 'ring', text: `${statusText} - offline` })
        }
        onDone()
      })
    } else {
      onDone()
    }
  }
}

/**
 * The output count the editor saves for a device type with one output of its own: the
 * passthrough, then the S2 and the PowerGuard output when enabled (outputRoles() in
 * victron-virtual-functions.js). With another count it is not clear which output is which.
 * @param {object} config - Node config
 * @param {object} deviceModule - Device type module
 * @returns {number}
 */
function editorOutputCount (config, deviceModule) {
  const s2 = deviceModule.supportsS2 && config.enable_s2support
  const powerGuard = deviceModule.powerGuardDirections?.some(direction => config[`powerguard_${direction}`])
  return 1 + (s2 ? 1 : 0) + (powerGuard ? 1 : 0)
}

module.exports = { makeSetPresence, editorOutputCount }
