const debug = require('debug')('node-red-contrib-victron:dbus')

// One a{sa{sv}} entry as dbus-native gives it: [path, [[name, [signature, [value]]], ...]]
function isItemsChangedEntry (entry) {
  return Array.isArray(entry) && typeof entry[0] === 'string' && Array.isArray(entry[1]) &&
    entry[1].every(property => Array.isArray(property) && Array.isArray(property[1]?.[1]))
}

function parseItemsChangedEntry (entry) {
  const m = { changed: true }
  m.path = entry[0]

  if (entry[1]) {
    entry[1].forEach(v => {
      switch (v[0]) {
        case 'Value':
          m.value = v[1][1][0]
          break
        case 'Text':
          m.text = v[1][1][0]
          break
      }
    })
  }

  return m
}

function processItemsChanged (msg, services, searchDeviceInstanceByName) {
  const messages = []

  if (!msg.body || !msg.body[0]) {
    return messages
  }

  msg.body[0].forEach(entry => {
    // A throw here would end Node-RED, as this runs in the D-Bus message handler
    if (!isItemsChangedEntry(entry)) {
      console.warn(`Ignored a malformed ItemsChanged entry from ${msg.sender}: ${JSON.stringify(entry)}`)
      return
    }
    const m = parseItemsChangedEntry(entry)

    // Without a path or a value there is nothing to update; null is kept out of the cache as in PropertiesChanged
    if (!m.path || m.value == null) {
      return
    }

    // Every service gets its name in _initService, so this only skips signals of services we don't track
    const service = services[msg.sender]
    if (!service || !service.name) {
      debug(`Ignored ItemsChanged from ${msg.sender}, not a service we track`)
      return
    }

    if (m.path === '/DeviceInstance') {
      service.deviceInstance = m.value
    }

    m.senderName = service.name.split('.').splice(0, 3).join('.')

    if (service.deviceInstance === null) {
      service.deviceInstance = searchDeviceInstanceByName(services, m.senderName, '')
    }

    m.deviceInstance = service.deviceInstance
    messages.push(m)
  })

  return messages
}

module.exports = {
  parseItemsChangedEntry,
  processItemsChanged
}
