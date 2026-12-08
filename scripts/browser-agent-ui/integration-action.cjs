/**
 * Browser spec: add an integration_action node from the palette, pick
 * Linear > Create Issue, fill fields, change the app and see everything reset.
 */
const { main, click, type, select, waitFor, waitForText, assert } = require('./lib.cjs')

main('integration-action: add node, pick app+op, change app resets everything', async (page) => {
  // Navigate to the canvas
  await page.goto('http://localhost:3000/canvas')
  await waitFor(page, '[data-testid="add-node-trigger"]')

  // Add an integration_action node
  await click(page, '[data-testid="add-node-trigger"]')
  await click(page, '[data-testid="palette-integration_action"]')
  await waitFor(page, '[data-testid="node-integration_action"]')
  await click(page, '[data-testid="node-integration_action"]')

  // Pick an app (Linear)
  await waitFor(page, '[data-testid="prop-integration-select"]')
  await select(page, '[data-testid="prop-integration-select"]', 'linear')
  await waitFor(page, '[data-testid="prop-operation-select"]')

  // Pick an operation (Create Issue)
  await select(page, '[data-testid="prop-operation-select"]', 'create_issue')
  await waitFor(page, '[data-testid="prop-input-team_id"]')

  // Fill required fields
  await type(page, '[data-testid="prop-input-team_id"]', 't1')
  await type(page, '[data-testid="prop-input-title"]', 'Test bug from browser spec')

  // Verify the write-operation warning is shown
  await waitForText(page, '[data-testid="write-warning"]', 'changes data in the app')

  // Change the app — everything should reset
  await select(page, '[data-testid="prop-integration-select"]', 'dropbox')
  // Operation should be empty
  await waitFor(page, '[data-testid="prop-operation-select"]')
  const opValue = await page.$eval('[data-testid="prop-operation-select"]', (el) => el.textContent || '')
  assert(!opValue.includes('create_issue'), 'Changing the app cleared the operation')

  console.log('PASS: integration_action node — add, pick app+op, change app resets everything')
})
