process.on('unhandledRejection', (reason, promise) => {
  console.error('=== UNHANDLED REJECTION (PREVENTING CRASH) ===')
  console.error('Promise:', promise)
  console.error('Reason:', reason)
  console.error('Reason type:', typeof reason)
  console.error('Is array:', Array.isArray(reason))
  console.error('Array contents:', JSON.stringify(reason, null, 2))
  console.error('Stack trace:')
  console.trace()
  console.error('=== END DEBUG ===')
})

module.exports = function (RED) {
  'use strict'

  const utils = require('../services/utils.js')
  const _ = require('lodash')
  const debug = require('debug')('node-red-contrib-victron:config-client')

  const VictronClient = require('../services/victron-client.js')

  /**
     * VictronClient should be initialized as a global singleton.
     * This way, deploying the flows doesn't reset the connection
     * and cache.
     */
  let globalClient = null

  /**
     * An endpoint for nodes to request services from - returns either a single service, or
     * all available services depending whether the requester gives the service parameter
     */

  function servicesHandler (req, res) {
    debug('Services endpoint hit, globalClient exists:', !!globalClient)
    debug('globalClient type:', typeof globalClient)
    if (globalClient) {
      debug('globalClient.system exists:', !!globalClient.system)
    }

    if (!globalClient) {
      debug('Returning 503 - Client not initialized')
      return res.status(503).send('Client not initialized')
    }

    try {
      const services = globalClient.system.listAvailableServices(req.params.service)
      debug('Found services:', services.length)
      const serialized = JSON.stringify(services)
      res.setHeader('Content-Type', 'application/json')
      return res.send(serialized)
    } catch (error) {
      debug('Error getting services:', error)
      return res.status(500).send('Error getting services')
    }
  }

  function cacheHandler (req, res) {
    if (!globalClient) return res.status(503).send('Client not initialized')
    const filtered = utils.filterCache(globalClient.system.cache, {
      filterBySerial: req.query.filter_by_serial
    })
    const serialized = utils.mapCacheToJsonResponse(filtered)
    res.setHeader('Content-Type', 'application/json')
    return res.send(serialized)
  }

  // On httpAdmin so the editor's relative URLs resolve under httpAdminRoot and keep any
  // reverse-proxy prefix such as Home Assistant ingress (#576).
  RED.httpAdmin.get('/victron/services/:service?', RED.auth.needsPermission('victron-client.read'), servicesHandler)
  RED.httpAdmin.get('/victron/cache', RED.auth.needsPermission('victron-client.read'), cacheHandler)

  /**
     * Victron Energy Configuration Node.
     *
     * This global configuration node is used by
     * all the other Victron Energy nodes to access the dbus.
     *
     * It keeps track of incoming status messages and updates
     * listening nodes' status in the UI accordingly.
     */
  function ConfigVictronClient (config) {
    debug('ConfigVictronClient constructor called')
    debug('NODE_RED_DBUS_ADDRESS:', process.env.NODE_RED_DBUS_ADDRESS)

    RED.nodes.createNode(this, config)
    this.connectionType = config.connectionType

    // Its nodes are refused; it must not take over the shared local client's status listeners or polling.
    if (utils.isRemoteConfigNode(this)) return

    if (!globalClient) {
      console.log('Creating new VictronClient')
      const enablePolling = config.enablePolling || false
      globalClient = new VictronClient(
        process.env.NODE_RED_DBUS_ADDRESS,
        { enablePolling }
      )
      globalClient.connect()
      globalClient.subscribe('com.victronenergy.settings', '/Settings/SystemSetup/SystemName', msg => {
        // Wrapped, as Node-RED drops a falsy payload and the editor would not see the name cleared
        RED.comms.publish('victron/system-name', { name: msg.value }, true)
      })
    }

    this.client = globalClient
    this.showValues = config.showValues
    this.enablePolling = config.enablePolling || false
    this.contextStore = config.contextStore
    let statusListeners = []

    /**
         * This node registers a VictronClient status update listener
         * that updates each node's statuses when a path gets added
         * or a service removed.
         *
         * Current architecture supports for service and path additions,
         * but only service-level disconnects (so, e.g. a disappearing
         * system relay doesn't get registered).
         */
    this.client.onStatusUpdate = (msg, status) => {
      statusListeners.forEach(obj => {
        if (obj.service && obj.service === msg.service) {
          if (status === utils.STATUS.SERVICE_REMOVE) { obj.node.status(utils.DISCONNECTED) } else if (status === utils.STATUS.PATH_ADD && obj.path === msg.path) {
            obj.node.status(utils.CONNECTED)
          } else if (status === utils.STATUS.SERVICE_MIGRATE) { obj.node.status(utils.MIGRATE) }
        }
      })
    }

    // isConnected function is called to check the node
    // connection state and adjust the node status accordingly
    this.addStatusListener = (listener, service, path) => {
      const id = utils.UUID()

      listener.status(utils.DISCONNECTED)
      // Upon initialization, the initial node status will be fetched from the cache
      if (service) {
        if (_.get(this.client, ['system', 'cache', service, path]) !== undefined) {
          listener.status(utils.CONNECTED)
        }
      }

      statusListeners.push({
        node: listener,
        service,
        path,
        id
      })

      return id
    }

    this.removeStatusListener = id => { statusListeners = statusListeners.filter(o => o.id !== id) }
  }

  RED.nodes.registerType('victron-client', ConfigVictronClient)
}
