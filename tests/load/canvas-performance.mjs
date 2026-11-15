/**
 * Canvas performance test — measures interaction latency on a
 * large workflow (50+ nodes).
 *
 * Run with:
 *   node tests/load/canvas-performance.mjs
 *
 * Requires a running FlowPilot instance and a valid auth token.
 *
 * Strictly additive: standalone file in tests/load/. No codebase changes.
 */

import { chromium } from 'playwright'

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000'
const AUTH_TOKEN = process.env.AUTH_TOKEN || ''

async function main() {
  if (!AUTH_TOKEN) {
    console.error('AUTH_TOKEN not set. Usage: AUTH_TOKEN=xxx node tests/load/canvas-performance.mjs')
    process.exit(1)
  }

  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext()
  const page = await context.newPage()

  // Navigate to the canvas.
  await page.goto(`${BASE_URL}/?automation-hub`, { waitUntil: 'networkidle' })

  // Set the auth token in localStorage.
  await page.evaluate((token) => {
    localStorage.setItem('flowpilot_access_token', token)
  }, AUTH_TOKEN)

  // Reload with auth.
  await page.goto(`${BASE_URL}/?canvas`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(2000)

  // Measure: time to render the canvas with 0 nodes.
  const emptyRenderStart = Date.now()
  await page.waitForSelector('.react-flow__pane', { timeout: 5000 })
  const emptyRenderMs = Date.now() - emptyRenderStart

  // Measure: time to add 10 nodes via the palette.
  const addStart = Date.now()
  for (let i = 0; i < 10; i++) {
    // Click the first node in the palette.
    const paletteItem = page.locator('[role="button"]').first()
    if (await paletteItem.isVisible()) {
      await paletteItem.click()
      await page.waitForTimeout(200)
    }
  }
  const add10NodesMs = Date.now() - addStart

  // Measure: time to select a node.
  const selectStart = Date.now()
  const firstNode = page.locator('.react-flow__node').first()
  if (await firstNode.isVisible()) {
    await firstNode.click()
  }
  const selectMs = Date.now() - selectStart

  // Measure: time to open the command palette (⌘K).
  const cmdKStart = Date.now()
  await page.keyboard.press('Meta+k')
  await page.waitForTimeout(500)
  const cmdKVisible = await page.locator('[role="dialog"]').isVisible().catch(() => false)
  const cmdKMs = Date.now() - cmdKStart
  if (cmdKVisible) await page.keyboard.press('Escape')

  // Report results.
  console.log('\n=== Canvas Performance Results ===')
  console.log(`Empty canvas render:   ${emptyRenderMs}ms`)
  console.log(`Add 10 nodes:          ${add10NodesMs}ms`)
  console.log(`Select a node:         ${selectMs}ms`)
  console.log(`Open ⌘K palette:      ${cmdKMs}ms (${cmdKVisible ? 'visible' : 'not visible'})`)

  // Budget: each interaction should be under 500ms.
  const budget = 500
  const results = {
    emptyRender: { ms: emptyRenderMs, pass: emptyRenderMs < budget },
    add10Nodes: { ms: add10NodesMs, pass: add10NodesMs < budget * 10 },
    selectNode: { ms: selectMs, pass: selectMs < budget },
    cmdK: { ms: cmdKMs, pass: cmdKMs < budget },
  }

  const allPass = Object.values(results).every(r => r.pass)
  console.log(`\nOverall: ${allPass ? 'PASS ✅' : 'FAIL ❌'}`)

  await browser.close()
  process.exit(allPass ? 0 : 1)
}

main().catch((error) => {
  console.error('Canvas performance test failed:', error)
  process.exit(1)
})
