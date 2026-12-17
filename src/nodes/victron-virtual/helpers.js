const { requestServiceName, WAITING_FOR_NAME_STATUS, waitingForNameWarning } = require('../victron-virtual-dbus-helpers')

/**
 * Creates a setPresence function for a virtual device node.
 * @param {object} node - The Node-RED node (must have bus, serviceName, presenceConnected, status)
 * @param {string} text - Device display label
 * @param {object} iface - Device interface (must have DeviceInstance)
 * @param {Function} [onPresenceChange] - Device module hook, called with (iface, connected) when presence changes
 * @param {Function} [isReplaced] - True once a reconnect, rewire or close replaced this setup
 * @returns {Function} setPresence(connected, onDone)
 */
function makeSetPresence (node, text, iface, onPresenceChange, isReplaced = () => node._closed) {
  // The flow can ask again before D-Bus has answered; apply the last request once the change in
  // progress ends
  let changing = false
  let wanted
  function setPresence (connected, onDone) {
    wanted = connected
    if (changing) return onDone()
    changing = true
    changePresence(connected, () => {
      changing = false
      onDone()
      // The setup that replaced this one decides the presence, also to stay offline at start
      if (wanted !== connected && !isReplaced()) setPresence(wanted, () => {})
    })
  }

  function changePresence (connected, onDone) {
    const statusText = `${text} (${iface.DeviceInstance})`
    let finished = false
    const finish = () => {
      if (!finished) {
        finished = true
        onDone()
      }
    }
    if (connected && !node.presenceConnected) {
      const stopWaiting = requestServiceName(node.bus, node.serviceName, {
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
      // A reconnect, rewire or close cancels the request; the message that asked still gets done
      node.cancelNameWait = () => {
        stopWaiting()
        finish()
      }
    } else if (!connected && node.presenceConnected) {
      if (node.cancelNameWait) node.cancelNameWait()
      // The connection that a reconnect or close ends may never answer
      node.cancelNameWait = finish
      node.bus.releaseName(node.serviceName, (err) => {
        // The connection of a replaced setup has ended. After close the node stays online, so a
        // queued request to come back does nothing and leaves the name to the next deploy's node.
        if (!err && !isReplaced()) {
          node.presenceConnected = false
          node.waitingForName = false
          onPresenceChange?.(iface, false)
          node.status({ fill: 'grey', shape: 'ring', text: `${statusText} - offline` })
        }
        finish()
      })
    } else {
      onDone()
    }
  }

  return setPresence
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
