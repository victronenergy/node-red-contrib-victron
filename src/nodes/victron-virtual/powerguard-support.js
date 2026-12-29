// PowerGuard on the GX limits what a device consumes or produces by writing to its
// /PowerGuard/<Direction> paths, see https://github.com/victronenergy/libpowerguard.
const DBUS_DIRECTION = { consumption: 'Consumption', production: 'Production' }

// Adds the paths of the directions ticked in the node config. Returns them in the shape of the
// output payload: { consumption: { active: <path>, power: <path>, current: { L1: <path> } } }.
function enablePowerGuardSupport ({ config, directions = [], ifaceDesc, iface }) {
  // A current limit is for one phase, so the device gets one for each phase it measures
  const phases = Object.keys(ifaceDesc.properties)
    .map(key => key.match(/^Ac\/(L\d)\/Current$/)?.[1])
    .filter(Boolean)

  const paths = {}
  for (const direction of directions.filter(direction => config[`powerguard_${direction}`])) {
    const root = `PowerGuard/${DBUS_DIRECTION[direction]}`
    const active = `${root}/Active`
    const power = `${root}/Ac/Power`
    const current = Object.fromEntries(phases.map(phase => [phase, `${root}/Ac/${phase}/Current`]))
    paths[direction] = { active, power, current }

    // Like the libpowerguard helpers: inactive and no limits (-1). Immediate, as a debounced
    // write from the flow could land after a newer write from PowerGuard.
    ifaceDesc.properties[active] = { type: 'i', immediate: true }
    iface[active] = 0
    for (const limit of [power, ...Object.values(current)]) {
      ifaceDesc.properties[limit] = { type: 'd', immediate: true }
      iface[limit] = -1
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

module.exports = { enablePowerGuardSupport, powerGuardPayload }
