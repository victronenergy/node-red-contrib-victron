/* global fixture, test, location */
const { setupFlow, getNodeRedEndpoint, setupVrmFixture, vrmRequestHeaders } = require('./utils.js')
const { mqttGetValue, mqttSetValue } = require('./mqtt-verify.js')
const { Selector, ClientFunction } = require('testcafe')

setupVrmFixture(
  fixture('GX system name')
)

const SETTINGS = 'com.victronenergy.settings'
const NAME_PATH = '/Settings/SystemSetup/SystemName'
// document.title would collapse the two spaces in the second name
const getTitle = ClientFunction(() => document.querySelector('title').textContent)

test('Show the GX system name in the editor header and tab title', async t => {
  const flowId = await setupFlow(t, 'flow-system-name')
  await t.navigateTo(`${getNodeRedEndpoint()}/#flow/${flowId}`)
  await t.eval(() => location.reload(true))
  await t.expect(
    Selector('.red-ui-tab.active').withAttribute('id', `red-ui-tab-${flowId}`).exists
  ).ok('Flow tab did not become active', { timeout: 30_000 })

  const originalName = await mqttGetValue(SETTINGS, NAME_PATH)
  try {
    for (const name of ['TestCafe GX', 'TestCafe  GX renamed']) {
      await mqttSetValue(SETTINGS, NAME_PATH, name)
      await t.expect(Selector('#victron-system-name').textContent).eql(name)
      await t.expect(getTitle()).match(new RegExp(`^${name} - .+ : TestCafe System Name$`))
    }
  } finally {
    await mqttSetValue(SETTINGS, NAME_PATH, originalName)
    // A Victron node added later would reuse its flow-scoped config node instead of making a global one
    await t.request.delete(`${getNodeRedEndpoint()}/flow/${flowId}`, { headers: vrmRequestHeaders(t) })
  }
})
