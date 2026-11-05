const { chromium } = require('playwright')

const baseUrl = process.env.E2E_BASE_URL
const primaryEmail = process.env.E2E_EMAIL
const primaryPassword = process.env.E2E_PASSWORD
const secondaryEmail = process.env.E2E_SECOND_EMAIL
const secondaryPassword = process.env.E2E_SECOND_PASSWORD

if (!baseUrl || !primaryEmail || !primaryPassword || !secondaryEmail || !secondaryPassword) {
  throw new Error('Browser E2E requires E2E_BASE_URL and both staging user credentials')
}

async function waitForCount(locator, expected, timeoutMs, description) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await locator.count() === expected) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out waiting for ${description}`)
}

async function signInAndOpenOffice(page, email, password) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' })
  await page.locator('#email').waitFor({ state: 'visible', timeout: 30000 })
  await page.locator('#email').fill(email)
  await page.locator('#password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const officeNav = page.getByRole('button', { name: 'Virtual Office' })
  await officeNav.waitFor({ state: 'visible', timeout: 30000 })
  await officeNav.click()
  await page.getByRole('heading', { name: 'Virtual Office', exact: true }).waitFor({ state: 'visible', timeout: 30000 })
  await page.getByTestId('virtual-office-grid').waitFor({ state: 'visible', timeout: 30000 })
  await page.getByTestId('office-connection-status').getByText(/connected/).waitFor({ state: 'visible', timeout: 20000 })
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
  const contextA = await browser.newContext()
  const contextB = await browser.newContext()
  const pageA = await contextA.newPage()
  const pageB = await contextB.newPage()
  const pageErrors = []
  pageA.on('pageerror', error => pageErrors.push(`primary: ${error.message}`))
  pageB.on('pageerror', error => pageErrors.push(`secondary: ${error.message}`))

  try {
    await Promise.all([
      signInAndOpenOffice(pageA, primaryEmail, primaryPassword),
      signInAndOpenOffice(pageB, secondaryEmail, secondaryPassword),
    ])
    await pageA.getByText('2 connected', { exact: true }).waitFor({ state: 'visible', timeout: 20000 })
    await pageB.getByText('2 connected', { exact: true }).waitFor({ state: 'visible', timeout: 20000 })

    await pageB.getByRole('button', { name: 'Set Busy', exact: true }).click()
    await waitForCount(pageA.getByTestId('office-member-status').filter({ hasText: /· busy$/ }), 1, 15000, 'second member busy presence in the first browser')
    await pageB.getByRole('button', { name: 'Set Online', exact: true }).click()
    await waitForCount(pageA.getByTestId('office-member-status').filter({ hasText: /· online$/ }), 2, 15000, 'both members online presence in the first browser')

    if (pageErrors.length) throw new Error(`Browser runtime errors: ${pageErrors.join('; ')}`)
    console.log('Browser E2E passed: two authenticated users joined the same office and observed live presence status changes.')
  } finally {
    await Promise.all([contextA.close(), contextB.close()])
    await browser.close()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
