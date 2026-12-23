/* global fixture, test, location, RED */

const { setupFlow, getNodeRedEndpoint, confirmNodeDialog, setupVrmFixture } = require('./utils.js')
const { Selector, ClientFunction } = require('testcafe')

setupVrmFixture(
  fixture('PowerGuard output wires')
)

// The wires as Deploy would save them
const nodeWires = ClientFunction(id => RED.nodes.convertNode(RED.nodes.node(id)).wires)

async function toggleCheckbox (t, nodeId, name) {
  await t.doubleClick(Selector('g').withAttribute('id', nodeId))
  await t.click(Selector(`#node-input-${name} + label`))
  await confirmNodeDialog(t)
}

// Node-RED keeps wires by port index, so the dialog must move the PowerGuard wire when the
// S2 output before it comes or goes, and drop it with the PowerGuard output.
test('Wires follow their output when S2 or PowerGuard is toggled', async t => {
  const flowId = await setupFlow(t, 'flow-powerguard')
  await t.navigateTo(`${getNodeRedEndpoint()}/#flow/${flowId}`)
  await t.eval(() => location.reload(true))
  await t.expect(Selector('.red-ui-tab.active').withAttribute('id', `red-ui-tab-${flowId}`).exists).ok('Flow tab did not become active')

  await toggleCheckbox(t, 'pgevcs1', 'enable_s2support')
  await t.expect(nodeWires('pgevcs1')).eql([['pgdevice'], ['pgpowerguard']])

  await toggleCheckbox(t, 'pgevcs1', 'enable_s2support')
  await t.expect(nodeWires('pgevcs1')).eql([['pgdevice'], [], ['pgpowerguard']])

  await toggleCheckbox(t, 'pgevcs1', 'powerguard_consumption')
  await t.expect(nodeWires('pgevcs1')).eql([['pgdevice'], []])
})
