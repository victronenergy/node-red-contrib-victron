/**
 * Shared backend logic for virtual switch functionality.
 * Used by both victron-virtual.js (legacy switch support) and victron-virtual-switch.js (dedicated node).
 *
 * This ensures:
 * - Single source of truth for switch logic
 * - Identical D-Bus output from both nodes
 * - Easier testing and maintenance
 */

const {
  SWITCH_TYPE_MAP,
  SWITCH_TYPE_NAMES,
  SWITCH_TYPE_BITMASK_NAMES,
  SWITCH_SECOND_OUTPUT_LABEL,
  SWITCH_THIRD_OUTPUT_LABEL,
  SWITCH_DEFAULT_PATH,
  STEPPED_DEFAULT_MAX
} = require('../nodes/victron-virtual-constants')

const { hsbToRgb } = require('./color-utils')

const DIMMING_KEY = 'SwitchableOutput/output_1/Dimming'
const DIMMING_RANGE_KEYS = {
  'SwitchableOutput/output_1/Settings/DimmingMin': 'min',
  'SwitchableOutput/output_1/Settings/DimmingMax': 'max'
}

// Status bitmask bit names (index = bit position)
const STATUS_BIT_NAMES = [
  'Powered', 'Tripped', 'Over temperature', 'Output fault',
  'Short fault', 'Disabled', 'Bypassed', 'Ext. control'
]

function statusFormat (v) {
  if (v == null || v === 0) return 'Off'
  if (v === 0x09) return 'On'
  return STATUS_BIT_NAMES.filter((_, i) => v & (1 << i)).join(', ') || String(v)
}

const STATUS_POWERED = 0x01
const STATUS_OUTPUT_FAULT = 0x08
const STATUS_FAULTS = 0x02 | 0x04 | 0x10 // Tripped, Over temperature, Short fault

// 0x09 (Powered + Output fault) is how Venus reports On, so bit 3 only counts
// as a fault when the output is not powered
function statusFaults (v) {
  const faults = v & (STATUS_FAULTS | STATUS_OUTPUT_FAULT)
  return v & STATUS_POWERED ? faults & ~STATUS_OUTPUT_FAULT : faults
}

function decodeStatus (v) {
  return {
    value: v,
    powered: !!(v & 0x01),
    tripped: !!(v & 0x02),
    overTemperature: !!(v & 0x04),
    outputFault: !!(v & 0x08),
    shortFault: !!(v & 0x10),
    disabled: !!(v & 0x20),
    bypassed: !!(v & 0x40),
    externalControl: !!(v & 0x80)
  }
}

/**
 * Parse the JSON encoded /Settings/Labels string array stored in the node config.
 *
 * @param {string} raw - JSON encoded array of strings (may be empty/undefined)
 * @returns {string[]|null} - Array of label strings, or null when unset/invalid
 */
function parseSwitchLabels (raw) {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    return parsed.map(label => label == null ? '' : String(label))
  } catch (e) {
    return null
  }
}

/**
 * GetText formatter for a /Settings/Labels string array.
 */
function formatSwitchLabels (v) {
  return Array.isArray(v) ? v.filter(label => label !== '').join(', ') : ''
}

/**
 * Look up the label for a Dimming value in a /Settings/Labels string array.
 *
 * @returns {string} - The label, or '' when there is none
 */
function formatSwitchLabel (labels, v) {
  if (!Array.isArray(labels) || v == null) return ''
  const label = labels[Number(v)]
  return typeof label === 'string' ? label : ''
}

/**
 * Creates D-Bus interface properties for a virtual switch based on configuration.
 *
 * @param {Object} config - Node configuration object containing switch settings
 * @param {Object} ifaceDesc - D-Bus interface description to populate with property definitions
 * @param {Object} iface - D-Bus interface object to populate with initial values
 * @returns {void} - Modifies ifaceDesc and iface in place
 */
function createSwitchProperties (config, ifaceDesc, iface) {
  const baseProperties = [
    { name: 'State', type: 'i', format: (v) => ({ 0: 'Off', 1: 'On' }[v] || 'unknown'), persist: true, immediate: true },
    { name: 'Status', type: 'i', format: statusFormat, persist: true, immediate: true },
    { name: 'Name', type: 's', persist: false },

    // we need value to be '' for Group and CustomName, compare logic below where we set iface[switchableOutputPropertyKey]
    { name: 'Settings/Group', type: 's', value: '', persist: false },
    { name: 'Settings/CustomName', type: 's', value: '', persist: false },

    {
      name: 'Settings/Type',
      type: 'i',
      format: (v) => SWITCH_TYPE_NAMES[v] || 'unknown',
      persist: false
    },
    { name: 'Settings/ValidTypes', type: 'i', value: 0x7 },
    {
      name: 'Settings/ShowUIControl',
      type: 'i',
      value: 1,
      min: 0,
      max: 6,
      persist: false,
      format: (v) => {
        if (v === 0) return 'Hidden'
        const parts = []
        if (v & 0b001) parts.push('All UIs')
        if (v & 0b010) parts.push('Local UI')
        if (v & 0b100) parts.push('Remote UIs')
        return parts.length > 0 ? parts.join(' + ') : 'Hidden'
      }
    },
    // 0 = all settings (CustomName, Group) are read-only in the GUI; they are stored in the flow, not the UI
    { name: 'Settings/Adjustable', type: 'i', value: 0, format: (v) => v === 0 ? 'Read-only' : 'Writable' }
  ]

  const switchType = Number(config.switch_1_type ?? 1)

  // TODO:: without having CustomName as property, the custom name won't show in dbus-spy, this also
  // seems to conflict with SwitchableOutoutput/output_x/Settings/CustomName
  ifaceDesc.properties.CustomName = {
    type: 's',
    persist: true
  }

  ifaceDesc.properties.State = { type: 'i' }
  iface.State = 0x100
  ifaceDesc.properties.DeviceInstance = { type: 'i' }
  ifaceDesc.properties.Serial = { type: 's', persist: true }

  // Add base properties for all switch types
  baseProperties.forEach(({ name, type, value, format, persist, immediate, min, max }) => {
    const switchableOutputPropertyKey = `SwitchableOutput/output_1/${name}`
    ifaceDesc.properties[switchableOutputPropertyKey] = { type, format, persist, immediate, min, max }

    let propValue = value
    if (name === 'Name') {
      // Find the format function for Settings/Type
      const typeProp = baseProperties.find(p => p.name === 'Settings/Type')
      let typeLabel = 'Switch'
      if (typeProp && typeof typeProp.format === 'function') {
        typeLabel = typeProp.format(switchType)
      }
      propValue = typeLabel
    }
    if (name === 'Settings/Type') propValue = switchType

    iface[switchableOutputPropertyKey] = propValue !== undefined ? propValue : 0

    if (name === 'Settings/ValidTypes') {
      // Only allow the currently selected switch type in the GUI.
      // This sets /Settings/ValidTypes to a bitmask with only the current type allowed.
      // Example: If switchType is 2, then 1 << 2 = 4, so only type 2 is valid.
      iface[switchableOutputPropertyKey] = 1 << switchType
    }
  })

  // Set CustomName and Group from config
  const customNameKey = 'SwitchableOutput/output_1/Settings/CustomName'
  iface[customNameKey] = config.switch_1_customname || ''

  const groupKey = 'SwitchableOutput/output_1/Settings/Group'
  iface[groupKey] = config.switch_1_group || ''

  const showUIControlKey = 'SwitchableOutput/output_1/Settings/ShowUIControl'
  iface[showUIControlKey] = Number(config.switch_1_show_ui_input ?? 1)

  // Type-specific properties
  if (switchType === 2) {
    // DIMMABLE switch
    const dimmingKey = 'SwitchableOutput/output_1/Dimming'
    ifaceDesc.properties[dimmingKey] = {
      type: 'd',
      format: (v) => v != null ? v.toFixed(1) + '%' : '',
      min: 0,
      max: 100,
      persist: true,
      immediate: true
    }
    iface[dimmingKey] = 0
  }

  if (switchType === SWITCH_TYPE_MAP.TEMPERATURE_SETPOINT) {
    // Dimming value (°C)
    const dimmingKey = 'SwitchableOutput/output_1/Dimming'
    ifaceDesc.properties[dimmingKey] = {
      type: 'd',
      format: (v) => v != null ? v.toFixed(1) + '°C' : '',
      min: Number(config.switch_1_min ?? 0),
      max: Number(config.switch_1_max ?? 100),
      persist: true,
      immediate: true
    }
    iface[dimmingKey] = Number(config.switch_1_initial ?? 0)

    // DimmingMin
    const minKey = 'SwitchableOutput/output_1/Settings/DimmingMin'
    ifaceDesc.properties[minKey] = {
      type: 'd',
      format: (v) => v != null ? v.toFixed(1) + '°C' : ''
    }
    iface[minKey] = Number(config.switch_1_min ?? 0)

    // DimmingMax
    const maxKey = 'SwitchableOutput/output_1/Settings/DimmingMax'
    ifaceDesc.properties[maxKey] = {
      type: 'd',
      format: (v) => v != null ? v.toFixed(1) + '°C' : ''
    }
    iface[maxKey] = Number(config.switch_1_max ?? 100)

    // StepSize
    const stepKey = 'SwitchableOutput/output_1/Settings/StepSize'
    ifaceDesc.properties[stepKey] = {
      type: 'd',
      format: (v) => v != null ? v.toFixed(1) + '°C' : ''
    }
    iface[stepKey] = Number(config.switch_1_step ?? 1)

    if (config.switch_1_include_measurement) {
      ifaceDesc.properties['SwitchableOutput/output_1/Measurement'] = {
        type: 'd',
        format: (v) => v != null ? v.toFixed(1) + '°C' : '',
        persist: false
      }
      iface['SwitchableOutput/output_1/Measurement'] = null
    }
  }

  if (switchType === SWITCH_TYPE_MAP.STEPPED) {
    // Stepped switch
    // /SwitchableOutput/x/Dimming holds selected option (1-based)
    // /SwitchableOutput/x/Settings/DimmingMax defines the number of options (mandatory)
    // /SwitchableOutput/x/Settings/Labels optionally names the options, indexed by Dimming value:
    // labels[1..DimmingMax] name the steps and labels[0] optionally names the Off state, which
    // turns the control into a single-choice switch in the GUIs
    const dimmingKey = 'SwitchableOutput/output_1/Dimming'
    const labelsKey = 'SwitchableOutput/output_1/Settings/Labels'
    const labels = parseSwitchLabels(config.switch_1_label)
    ifaceDesc.properties[dimmingKey] = {
      type: 'i',
      format: (v) => {
        if (v == null) return ''
        const label = formatSwitchLabel(iface[labelsKey], v)
        return label ? `Option ${v} (${label})` : `Option ${v}`
      },
      min: 0,
      max: Number(config.switch_1_max || STEPPED_DEFAULT_MAX),
      persist: true,
      immediate: true
    }
    iface[dimmingKey] = 0

    const maxKey = 'SwitchableOutput/output_1/Settings/DimmingMax'
    ifaceDesc.properties[maxKey] = {
      type: 'i',
      format: (v) => v != null ? `Options: ${v}` : ''
    }
    iface[maxKey] = Number(config.switch_1_max || STEPPED_DEFAULT_MAX)

    if (labels && labels.some(label => label !== '')) {
      ifaceDesc.properties[labelsKey] = {
        type: 'as',
        format: formatSwitchLabels
      }
      iface[labelsKey] = labels
    }
  }

  if (switchType === SWITCH_TYPE_MAP.DROPDOWN) {
    const typeKey = 'SwitchableOutput/output_1/Settings/Type'
    const dimmingKey = 'SwitchableOutput/output_1/Dimming'
    const labelsKey = 'SwitchableOutput/output_1/Settings/Labels'

    // Set type to 6 for dropdown
    ifaceDesc.properties[typeKey] = {
      type: 'i',
      format: (v) => v
    }
    iface[typeKey] = 6

    // Get labels from config - a JSON encoded string array, indexed by Dimming value
    const labels = parseSwitchLabels(config.switch_1_label) || []

    // Dimming holds the index of the selected option
    ifaceDesc.properties[dimmingKey] = {
      type: 'i',
      format: (v) => formatSwitchLabel(iface[labelsKey], v) || (v != null ? String(v) : ''),
      persist: true
    }
    iface[dimmingKey] = 0

    ifaceDesc.properties[labelsKey] = {
      type: 'as',
      format: formatSwitchLabels
    }
    iface[labelsKey] = labels
  }

  if (switchType === SWITCH_TYPE_MAP.NUMERIC_INPUT) {
    // State is not used for numeric input, only 'Dimming'
    delete ifaceDesc.properties[stateKey]
  }

  if (switchType === SWITCH_TYPE_MAP.BILGE_PUMP) {
    // different format for status property
    ifaceDesc.properties[stateKey].format = (v) => ({ 0: 'Auto', 1: 'On' }[v] || 'unknown')
    // Status 0x00 is *not* off for a bilge pump, it is "Not running"
    ifaceDesc.properties[statusKey].format = (v) => v === 0 ? 'Not running' : statusFormat(v)
  }

  if (switchType === SWITCH_TYPE_MAP.BASIC_SLIDER || switchType === SWITCH_TYPE_MAP.NUMERIC_INPUT) {
    const dimmingKey = 'SwitchableOutput/output_1/Dimming'
    ifaceDesc.properties[dimmingKey] = {
      type: 'd',
      format: (v) => v != null ? v.toFixed(1) : '',
      min: Number(config.switch_1_min ?? 0),
      max: Number(config.switch_1_max ?? 100),
      persist: true
    }
    iface[dimmingKey] = Number(config.switch_1_initial ?? 0)

    // DimmingMin
    const minKey = 'SwitchableOutput/output_1/Settings/DimmingMin'
    ifaceDesc.properties[minKey] = {
      type: 'd',
      format: (v) => v != null ? v.toFixed(1) : ''
    }
    iface[minKey] = Number(config.switch_1_min ?? 0)

    // DimmingMax
    const maxKey = 'SwitchableOutput/output_1/Settings/DimmingMax'
    ifaceDesc.properties[maxKey] = {
      type: 'd',
      format: (v) => v != null ? v.toFixed(1) : ''
    }
    iface[maxKey] = Number(config.switch_1_max ?? 100)

    // StepSize
    const stepKey = 'SwitchableOutput/output_1/Settings/StepSize'
    ifaceDesc.properties[stepKey] = {
      type: 'd',
      format: (v) => v != null ? v.toFixed(1) : ''
    }
    iface[stepKey] = Number(config.switch_1_step ?? 1)

    const unitKey = 'SwitchableOutput/output_1/Settings/Unit'
    ifaceDesc.properties[unitKey] = {
      type: 's',
      format: (v) => v || ''
    }
    iface[unitKey] = config.switch_1_unit || ''
  }

  if (switchType === SWITCH_TYPE_MAP.THREE_STATE) {
    const autoKey = 'SwitchableOutput/output_1/Auto'
    ifaceDesc.properties[autoKey] = {
      type: 'i',
      format: (v) => v === 1 ? 'Auto' : 'Manual',
      persist: true
    }
    iface[autoKey] = 0
  }

  if (switchType === SWITCH_TYPE_MAP.RGB_COLOR_WHEEL ||
    switchType === SWITCH_TYPE_MAP.CCT_WHEEL ||
    switchType === SWITCH_TYPE_MAP.RGB_WHITE_DIMMER) {
    // LightControls is an array containing [Hue(0-360°), Saturation(0-100%), Brightness(0-100%), White(0-100%), ColorTemperature(0-6500K)]
    // All types use the full 5-element array
    const lightControlKey = 'SwitchableOutput/output_1/LightControls'
    ifaceDesc.properties[lightControlKey] = {
      type: 'ai', // array of integers
      format: (v) => {
        if (Array.isArray(v) && v.length >= 5) {
          if (switchType === SWITCH_TYPE_MAP.RGB_COLOR_WHEEL) {
            return `H:${v[0]}° S:${v[1]}% B:${v[2]}%`
          } else if (switchType === SWITCH_TYPE_MAP.CCT_WHEEL) {
            return `B:${v[2]}% CT:${v[4]}K`
          } else if (switchType === SWITCH_TYPE_MAP.RGB_WHITE_DIMMER) {
            return `H:${v[0]}° S:${v[1]}% B:${v[2]}% W:${v[3]}%`
          }
        }
        return String(v) || ''
      },
      persist: true
    }
    iface[lightControlKey] = [0, 0, 0, 0, 0] // Default: all zeros

    // Calculate ValidTypes based on selected checkboxes
    const validTypesKey = 'SwitchableOutput/output_1/Settings/ValidTypes'
    let validTypes = 0
    if (config.switch_1_rgb_color_wheel) validTypes |= (1 << SWITCH_TYPE_MAP.RGB_COLOR_WHEEL)
    if (config.switch_1_cct_wheel) validTypes |= (1 << SWITCH_TYPE_MAP.CCT_WHEEL)
    if (config.switch_1_rgb_white_dimmer) validTypes |= (1 << SWITCH_TYPE_MAP.RGB_WHITE_DIMMER)

    // Determine the initial RGB type - use first enabled type
    // Default to RGB_COLOR_WHEEL if nothing is selected (and enable it in ValidTypes)
    let rgbSwitchType = SWITCH_TYPE_MAP.RGB_COLOR_WHEEL
    if (config.switch_1_rgb_color_wheel) {
      rgbSwitchType = SWITCH_TYPE_MAP.RGB_COLOR_WHEEL
    } else if (config.switch_1_cct_wheel) {
      rgbSwitchType = SWITCH_TYPE_MAP.CCT_WHEEL
    } else if (config.switch_1_rgb_white_dimmer) {
      rgbSwitchType = SWITCH_TYPE_MAP.RGB_WHITE_DIMMER
    } else {
      // If no checkboxes selected, default to RGB_COLOR_WHEEL and add it to ValidTypes
      validTypes |= (1 << SWITCH_TYPE_MAP.RGB_COLOR_WHEEL)
    }

    // Override the Settings/Type to match the first enabled RGB type
    const typeKey = 'SwitchableOutput/output_1/Settings/Type'
    iface[typeKey] = rgbSwitchType

    // Add ValidTypes property definition with formatter
    ifaceDesc.properties[validTypesKey] = {
      type: 'i',
      format: (v) => {
        if (v == null || v === 0) return 'None'
        const names = []
        for (const [bitPosition, name] of Object.entries(SWITCH_TYPE_BITMASK_NAMES)) {
          if (v & (1 << bitPosition)) {
            names.push(name)
          }
        }
        return names.length > 0 ? names.join(', ') : 'None'
      }
    }
    iface[validTypesKey] = validTypes
  }

  followDimmingRange(ifaceDesc, iface)
}

/**
 * dbus-victron-virtual validates Dimming writes against the min/max declared on the property,
 * so these must follow DimmingMin/DimmingMax when a flow or the GX changes them (#598).
 * Getters keep every write path in step; a null or non-numeric setting keeps the configured bound.
 */
function followDimmingRange (ifaceDesc, iface) {
  const dimming = ifaceDesc.properties[DIMMING_KEY]
  if (!dimming) return
  for (const [key, bound] of Object.entries(DIMMING_RANGE_KEYS)) {
    if (!ifaceDesc.properties[key]) continue
    const configured = dimming[bound]
    Object.defineProperty(dimming, bound, {
      get: () => Number.isFinite(iface[key]) ? iface[key] : configured,
      enumerable: true
    })
  }
}

/**
 * Generates a human-readable status text for the switch node based on configuration.
 *
 * @param {Object} config - Node configuration object
 * @returns {string} - Status text (e.g., "Toggle switch", "Dimmable switch", "RGB control")
 */
function getSwitchStatusText (config) {
  const switchType = Number(config.switch_1_type ?? 1)

  const switchTypeLabels = {
    [SWITCH_TYPE_MAP.MOMENTARY]: 'Momentary',
    [SWITCH_TYPE_MAP.TOGGLE]: 'Toggle',
    [SWITCH_TYPE_MAP.DIMMABLE]: 'Dimmable',
    [SWITCH_TYPE_MAP.TEMPERATURE_SETPOINT]: 'Temperature setpoint',
    [SWITCH_TYPE_MAP.STEPPED]: 'Stepped',
    [SWITCH_TYPE_MAP.DROPDOWN]: 'Dropdown',
    [SWITCH_TYPE_MAP.BASIC_SLIDER]: 'Basic slider',
    [SWITCH_TYPE_MAP.NUMERIC_INPUT]: 'Numeric input',
    [SWITCH_TYPE_MAP.THREE_STATE]: 'Three-state',
    [SWITCH_TYPE_MAP.BILGE_PUMP]: 'Bilge pump',
    [SWITCH_TYPE_MAP.RGB_COLOR_WHEEL]: 'RGB control',
    [SWITCH_TYPE_MAP.CCT_WHEEL]: 'RGB control',
    [SWITCH_TYPE_MAP.RGB_WHITE_DIMMER]: 'RGB control'
  }
  const typeLabel = switchTypeLabels[switchType] || 'Switch'

  return `${typeLabel} switch`
}

/**
 * Handles switch-specific output message generation when D-Bus properties change.
 * This function is called from the emitCallback when ItemsChanged signals are received.
 *
 * @param {Object} config - Node configuration object
 * @param {Object} node - Node-RED node instance
 * @param {string} propName - D-Bus property name that changed (e.g., "SwitchableOutput/output_1/State")
 * @param {*} propValue - New value of the property
 * @returns {void} - Sends output messages via node.send() if values changed
 */
function handleSwitchOutputs (config, node, propName, propValue) {
  if (config.outputs <= 1) return
  if (!node.lastSentValues) node.lastSentValues = {}

  const msgs = buildSwitchOutputMsgs(config, node.iface, node.name, node.ifaceDesc)
  let hasChanges = false

  for (let i = 1; i < msgs.length; i++) {
    const msg = msgs[i]
    if (msg == null) continue
    const serialized = sentValueKey(msg)
    if (node.lastSentValues[msg.source_path] === serialized) {
      msgs[i] = null
    } else {
      node.lastSentValues[msg.source_path] = serialized
      hasChanges = true
    }
  }

  if (hasChanges) node.send(msgs)
}

const stateKey = 'SwitchableOutput/output_1/State'
const statusKey = 'SwitchableOutput/output_1/Status'

/**
 * Updates node.status to reflect the current switch state.
 * Uses ifaceDesc format functions so each switch type shows meaningful values.
 * Called after initial connect and on any property change.
 *
 * @param {Object} config - Node configuration object
 * @param {Object} node - Node-RED node instance (must have node.iface and node.ifaceDesc)
 */
function updateSwitchStatus (config, node, actionNotificationMessage) {
  // use a symbol property to track actionNotificationMessages, as there could be multiple in a sequence
  const notificationMessagesSymbol = Symbol.for('actionNotificationMessage')
  if (!node[notificationMessagesSymbol]) {
    node[notificationMessagesSymbol] = []
  }

  if (actionNotificationMessage) {
    node[notificationMessagesSymbol].push(actionNotificationMessage)
  }

  const switchType = parseInt(config.switch_1_type, 10)
  const iface = node.iface
  const ifaceDesc = node.ifaceDesc
  if (!iface || !ifaceDesc) return

  const deviceInstance = iface.DeviceInstance

  function fmt (key) {
    const val = iface[key]
    const prop = ifaceDesc.properties[key]
    if (val == null) return '-'
    if (prop && typeof prop.format === 'function') return prop.format(val)
    return String(val)
  }

  const autoKey = 'SwitchableOutput/output_1/Auto'
  const dimmingKey = 'SwitchableOutput/output_1/Dimming'

  let text

  if (switchType === SWITCH_TYPE_MAP.THREE_STATE) {
    text = `${fmt(stateKey)} | ${fmt(autoKey)} (${deviceInstance})`
  } else if (switchType === SWITCH_TYPE_MAP.BILGE_PUMP) {
    text = `${fmt(stateKey)} | ${fmt(statusKey)} (${deviceInstance})`
  } else if (switchType === SWITCH_TYPE_MAP.TEMPERATURE_SETPOINT) {
    text = `${fmt(dimmingKey)} (${deviceInstance})`
  } else if (switchType === SWITCH_TYPE_MAP.BASIC_SLIDER) {
    const unit = iface['SwitchableOutput/output_1/Settings/Unit'] || ''
    const val = iface[dimmingKey]
    text = `${val != null ? val.toFixed(1) : '-'}${unit} (${deviceInstance})`
  } else if (switchType === SWITCH_TYPE_MAP.NUMERIC_INPUT) {
    text = `${fmt(dimmingKey)} (${deviceInstance})`
  } else if (
    switchType === SWITCH_TYPE_MAP.DIMMABLE ||
    switchType === SWITCH_TYPE_MAP.STEPPED
  ) {
    text = `${fmt(stateKey)} | ${fmt(dimmingKey)} (${deviceInstance})`
  } else {
    text = `${fmt(stateKey)} (${deviceInstance})`
  }

  // append our text as the last message to be shown
  node[notificationMessagesSymbol].push(text)

  function updateStatusWithNextMessage () {
    const nextMessage = node[notificationMessagesSymbol].shift()
    if (nextMessage) {
      node.status({ fill: node[notificationMessagesSymbol].length > 0 ? 'blue' : 'green', shape: 'dot', text: nextMessage })
      // node.status({ fill: 'green', shape: 'dot', text })
      if (node[notificationMessagesSymbol].length > 0) {
        setTimeout(updateStatusWithNextMessage, 1000)
      }
    }
  }

  updateStatusWithNextMessage()
}

// Shaped as a Node-RED status ({fill, shape, text}), as msg.status is reserved
// for that and a debug node with automatic status displays it. It shows the
// State, because a virtual switch's Status stays 0 unless the flow writes it,
// except on a fault, and on a bilge pump, whose State is its mode (Auto/On)
// while Status tells whether it runs.
function buildMsgStatus (switchType, stateValue, statusValue, ifaceDesc) {
  const format = (key, v) => (ifaceDesc?.properties?.[key]?.format || String)(v)
  const faults = statusFaults(statusValue)
  let on, text
  if (faults) {
    on = statusValue & STATUS_POWERED
    text = statusFormat(on | faults)
  } else if (switchType === SWITCH_TYPE_MAP.BILGE_PUMP) {
    on = statusValue & STATUS_POWERED
    text = format(statusKey, statusValue)
  } else {
    on = stateValue
    text = format(stateKey, stateValue)
  }
  return {
    ...decodeStatus(statusValue),
    fill: faults ? 'red' : on ? 'green' : 'grey',
    shape: on ? 'dot' : 'ring',
    text
  }
}

// msg.status is part of the key, so a Status change alone is sent too
function sentValueKey (msg) {
  return JSON.stringify([msg.payload, msg.status?.value])
}

/**
 * Builds the output message array for a switch node from the current iface state.
 * Output 1 is always null (passthrough only). Outputs 2 and 3 depend on switch type.
 *
 * @param {Object} config - Node configuration object
 * @param {Object} iface - D-Bus interface object with current property values
 * @param {string} nodeName - Node name used in message topics
 * @param {Object} [ifaceDesc] - D-Bus interface description, for the State wording in msg.status
 * @returns {Array} Message array [null, msg2OrNull, msg3OrNull]
 */
function buildSwitchOutputMsgs (config, iface, nodeName, ifaceDesc) {
  const switchType = parseInt(config.switch_1_type, 10)
  const name = nodeName || 'Virtual switch'
  const msgs = [null]

  if (config.outputs >= 2) {
    const secondOutputLabel = SWITCH_SECOND_OUTPUT_LABEL[switchType]
    const hasSpecialSecondOutput = secondOutputLabel !== undefined && secondOutputLabel !== 'State'

    if (hasSpecialSecondOutput) {
      const dimValue = iface['SwitchableOutput/output_1/Dimming']
      msgs[1] = dimValue != null
        ? {
            payload: Number(dimValue),
            topic: `${name}/${secondOutputLabel.toLowerCase()}`,
            source_path: '/SwitchableOutput/output_1/Dimming'
          }
        : null
    } else {
      const stateValue = iface[stateKey]
      const statusValue = iface[statusKey]
      msgs[1] = stateValue != null
        ? {
            payload: stateValue,
            topic: `${name}/state`,
            source_path: '/' + stateKey,
            ...(statusValue != null ? { status: buildMsgStatus(switchType, stateValue, statusValue, ifaceDesc) } : {})
          }
        : null
    }
  }

  if (config.outputs >= 3) {
    if (switchType === SWITCH_TYPE_MAP.THREE_STATE) {
      const autoValue = iface['SwitchableOutput/output_1/Auto']
      msgs[2] = autoValue != null
        ? {
            payload: autoValue,
            topic: `${name}/auto`,
            source_path: '/SwitchableOutput/output_1/Auto'
          }
        : null
    } else if (
      switchType === SWITCH_TYPE_MAP.RGB_COLOR_WHEEL ||
      switchType === SWITCH_TYPE_MAP.CCT_WHEEL ||
      switchType === SWITCH_TYPE_MAP.RGB_WHITE_DIMMER
    ) {
      const lightControls = iface['SwitchableOutput/output_1/LightControls']
      if (lightControls != null) {
        const topicLabel = SWITCH_THIRD_OUTPUT_LABEL[switchType] || 'lightcontrols'
        const [hue, saturation, brightness, white, colorTemp] = lightControls
        const rgb = hsbToRgb(hue, saturation, brightness)
        msgs[2] = {
          payload: lightControls,
          topic: `${name}/${topicLabel.toLowerCase()}`,
          source_path: '/SwitchableOutput/output_1/LightControls',
          rgb,
          hsb: { hue, saturation, brightness },
          white,
          colorTemperature: colorTemp
        }
      } else {
        msgs[2] = null
      }
    } else {
      const dimValue = iface['SwitchableOutput/output_1/Dimming']
      msgs[2] = dimValue != null
        ? {
            payload: dimValue,
            topic: `${name}/${(SWITCH_THIRD_OUTPUT_LABEL[switchType] || 'value').toLowerCase()}`,
            source_path: '/SwitchableOutput/output_1/Dimming'
          }
        : null
    }
  }

  return msgs
}

/**
 * Emits the current switch state on outputs 2 and 3 immediately after connect.
 * Allows downstream nodes to see the current state without waiting for a change.
 * Also seeds node.lastSentValues so handleSwitchOutputs skips re-emitting on first call.
 *
 * @param {Object} config - Node configuration object
 * @param {Object} node - Node-RED node instance (must have node.iface)
 */
function emitInitialSwitchOutputs (config, node) {
  if (config.outputs <= 1 || !node.iface) return

  const msgs = buildSwitchOutputMsgs(config, node.iface, node.name, node.ifaceDesc)

  if (!node.lastSentValues) node.lastSentValues = {}
  for (let i = 1; i < msgs.length; i++) {
    const msg = msgs[i]
    if (msg != null) node.lastSentValues[msg.source_path] = sentValueKey(msg)
  }

  node.send(msgs)
}

/**
 * Expands msg.payload into a D-Bus path object using the type's default path.
 * A plain (non-object) value is treated as a shorthand for the default writable path.
 * RGB switch types have no meaningful default and return null for plain values.
 *
 * @param {*} payload - msg.payload from the input message
 * @param {number} switchType - The SWITCH_TYPE_MAP value for this node
 * @returns {Object|null|*} - Expanded object, null if type has no shortcut, or original if already an object
 */
function expandSwitchPayload (payload, switchType) {
  if (typeof payload === 'object') return payload
  const defaultPath = SWITCH_DEFAULT_PATH[switchType]
  if (!defaultPath) return null
  return { [defaultPath]: payload }
}

/**
 * Returns true if the incoming payload should be written to D-Bus given the current Auto state.
 * For non-three-state switches, always returns true. For three-state switches, the
 * switch_1_passthrough_mode config field controls when writes are allowed:
 *   'always'    - always write (same as other switch types)
 *   'auto_only' - only write when Auto=1 (default; prevents automations from overriding manual control)
 *
 * A payload that sets Auto=1 is always allowed through so Node-RED can restore auto mode
 * even when the switch was put into manual mode on the GX device.
 *
 * @param {Object} config - Node configuration object
 * @param {Object} iface - D-Bus interface object with current property values
 * @param {Object} payload - The expanded msg.payload about to be written
 * @returns {boolean} true if the payload should be applied to D-Bus
 */
function shouldApplyPayloadToDBus (config, iface, payload) {
  const switchType = Number(config.switch_1_type ?? 1)
  if (switchType !== SWITCH_TYPE_MAP.THREE_STATE) return true

  const mode = config.switch_1_passthrough_mode ?? 'always'
  if (mode === 'always') return true

  if (payload && (payload['SwitchableOutput/output_1/Auto'] === 1 || payload['/SwitchableOutput/output_1/Auto'] === 1)) return true

  const autoValue = iface ? iface['SwitchableOutput/output_1/Auto'] : null
  const isAuto = autoValue === 1

  if (mode === 'auto_only') return isAuto

  return true
}

/**
 * Splits values into batches for setValuesLocally, range settings first, so a Dimming value
 * in the same payload is validated against the new range.
 *
 * @param {Object} values - Property/value pairs, keys with or without leading slash
 * @returns {Object[]} Non-empty batches to apply in order
 */
function splitRangeFirst (values) {
  const range = {}
  const rest = {}
  for (const [key, value] of Object.entries(values)) {
    const target = DIMMING_RANGE_KEYS[key.replace(/^\//, '')] ? range : rest
    target[key] = value
  }
  return [range, rest].filter(batch => Object.keys(batch).length > 0)
}

module.exports = {
  createSwitchProperties,
  getSwitchStatusText,
  buildSwitchOutputMsgs,
  handleSwitchOutputs,
  updateSwitchStatus,
  emitInitialSwitchOutputs,
  expandSwitchPayload,
  shouldApplyPayloadToDBus,
  splitRangeFirst,
  STEPPED_DEFAULT_MAX
}
