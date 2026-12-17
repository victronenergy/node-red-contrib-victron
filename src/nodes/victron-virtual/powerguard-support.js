// PowerGuard (venus-powerguard) limits what the devices behind a grid connection consume or
// produce. It controls a service that has /PowerGuard/<Direction>/Active and at least one limit
// path: it writes the limits and Active, and the flow applies them.
const DBUS_DIRECTION = { consumption: 'Consumption', production: 'Production' }

// PowerGuard maps a current limit onto the phase in its path, so the limits follow the phases
// the device reports on: a single-phase device on L2 gets Ac/L2/Current only.
function devicePhases (ifaceDesc) {
  return Object.keys(ifaceDesc.properties)
    .map(key => key.match(/^Ac\/(L\d)\/Power$/)?.[1])
    .filter(Boolean)
}

function directionPaths (direction, phases) {
  const root = `PowerGuard/${DBUS_DIRECTION[direction]}`
  return {
    active: `${root}/Active`,
    power: `${root}/Ac/Power`,
    current: Object.fromEntries(phases.map(phase => [phase, `${root}/Ac/${phase}/Current`]))
  }
}

// Returns the paths in the shape of the output payload.
function enablePowerGuardSupport ({ config, directions = [], ifaceDesc, iface, previousIface }) {
  const phases = devicePhases(ifaceDesc)
  const paths = Object.fromEntries(directions
    .filter(direction => config[`powerguard_${direction}`])
    .map(direction => [direction, directionPaths(direction, phases)]))

  // Not debounced, so a write from the flow cannot land after a newer write from PowerGuard.
  // Like the libpowerguard helpers, a new device starts inactive and without limits (-1). After a
  // reconnect it keeps its limits: PowerGuard expects that, and releases them when they are stale.
  for (const { active, power, current } of Object.values(paths)) {
    // An INT32: 0 is inactive, anything else active
    ifaceDesc.properties[active] = { type: 'i', min: -(2 ** 31), max: 2 ** 31 - 1, immediate: true }
    iface[active] = previousIface?.[active] ?? 0
    for (const limit of [power, ...Object.values(current)]) {
      ifaceDesc.properties[limit] = { type: 'd', min: -1, immediate: true }
      iface[limit] = previousIface?.[limit] ?? -1
    }
  }
  return paths
}

function powerGuardPayload (paths, iface) {
  return Object.fromEntries(Object.entries(paths).map(([direction, { active, power, current }]) => [direction, {
    active: !!iface[active],
    power: iface[power],
    current: Object.fromEntries(Object.entries(current).map(([phase, path]) => [phase, iface[path]]))
  }]))
}

// The flow may write the paths of an enabled direction too, to test or to use them without PowerGuard;
// the last write wins. Checked here as well as by setValuesLocally, so a message with a bad value is
// refused as a whole, with a warning, and a string or a fraction is refused instead of converted.
function refusedPowerGuardInput (payload, properties) {
  const fits = (declaration, value) => Number.isFinite(value) &&
    (declaration.type !== 'i' || Number.isInteger(value)) && !(value < declaration.min) && !(value > declaration.max)
  return Object.entries(payload)
    .filter(([key, value]) => {
      const declaration = properties[key.replace(/^\//, '')]
      return /^\/?PowerGuard\//.test(key) && !(declaration && fits(declaration, value))
    })
    .map(([key]) => key)
}

module.exports = { enablePowerGuardSupport, powerGuardPayload, refusedPowerGuardInput }
