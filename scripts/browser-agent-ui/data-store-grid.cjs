// Data Store grid: real Data Stores page, reached from the sidebar, mocked API. Covers the typed table, click-to-edit,
// Enter saves and keeps the other columns, Esc cancels without closing the dialog, invalid input is not sent, and the
// search across keys and values that stays set after an edit.
const { chromium } = require('playwright')
const { BASE, ok, install, makeState, main } = require('./lib.cjs')

main('data-store-grid', async r => {
  const browser = await chromium.launch()
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage()
  const pageErrors = []
  page.on('pageerror', e => pageErrors.push(e.message))
  await install(page, makeState({ role: 'owner' }))

  const store = { id: 's1', name: 'People', description: '', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', rowCount: 2, columns: [{ name: 'Name', type: 'text' }, { name: 'Age', type: 'number' }, { name: 'Active', type: 'boolean' }], ttl_days: null, key_field: null }
  const rows = [
    { id: 'r1', key: 'ada', value: { Name: 'Ada', Age: 36, Active: true }, updatedAt: '2026-12-01T00:00:00Z' },
    { id: 'r2', key: 'bob', value: { Name: 'Bob', Age: 41, Active: false }, updatedAt: '2026-12-01T00:00:00Z' },
  ]
  const puts = []
  await page.route('**/api/v1/data-stores**', async route => {
    const req = route.request()
    const p = new URL(req.url()).pathname
    const m = req.method()
    if (p === '/api/v1/data-stores' && m === 'GET') return route.fulfill(ok({ dataStores: [store] }))
    if (p === '/api/v1/data-stores/s1/rows' && m === 'GET') return route.fulfill(ok({ rows }))
    if (p === '/api/v1/data-stores/s1/rows' && m === 'PUT') {
      const body = JSON.parse(req.postData())
      puts.push(body)
      const row = rows.find(x => x.key === body.key)
      if (row) row.value = body.value
      return route.fulfill(ok({}))
    }
    return route.fulfill(ok({ dataStores: [] }))
  })

  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /Data Stores/ }).first().click({ timeout: 30000 })
  // The page can take a moment to become interactive, so retry the click until the row inspector opens.
  for (let attempt = 0; attempt < 10; attempt++) {
    await page.getByRole('button', { name: 'Open', exact: true }).first().click({ timeout: 30000 })
    if (await page.getByRole('dialog').isVisible().catch(() => false)) break
    await page.waitForTimeout(1000)
  }
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('table').waitFor({ timeout: 30000 })

  const headers = await dialog.locator('thead th').allInnerTexts()
  r.check('first header is the key column', headers[0] === 'key', headers.join('|'))
  r.check('Name, Age and Active columns are present', ['Name', 'Age', 'Active'].every(n => headers.some(h => h.startsWith(n))))
  const overflow = await dialog.evaluate(el => el.scrollWidth - el.clientWidth)
  r.check('dialog has no horizontal overflow', overflow <= 1, 'overflow ' + overflow + 'px')

  // Enter saves; the other columns of the row are kept.
  await dialog.getByRole('button', { name: 'Name for ada: Ada' }).click()
  const input = dialog.getByLabel('Edit Name for ada')
  r.check('clicking a cell opens an input', await input.isVisible())
  await input.fill('Ada Lovelace')
  await input.press('Enter')
  await page.waitForTimeout(800)
  const last = puts[puts.length - 1] || {}
  r.check('Enter saves the typed value under the same key', last.key === 'ada' && last.value && last.value.Name === 'Ada Lovelace', JSON.stringify(last))
  r.check('other columns are kept on save', last.value && last.value.Age === 36 && last.value.Active === true, JSON.stringify(last.value))
  r.check('edited cell shows the new value', await dialog.getByRole('button', { name: 'Name for ada: Ada Lovelace' }).isVisible())

  // Esc cancels without saving and leaves the dialog open.
  const putsBefore = puts.length
  await dialog.getByRole('button', { name: 'Age for bob: 41' }).click()
  const age = dialog.getByLabel('Edit Age for bob')
  await age.fill('99')
  await age.press('Escape')
  await page.waitForTimeout(800)
  r.check('Esc cancels without saving', puts.length === putsBefore)
  r.check('Esc keeps the dialog open', await dialog.getByRole('table').isVisible())
  r.check('cancelled cell keeps its old value', await dialog.getByRole('button', { name: 'Age for bob: 41' }).isVisible())

  // Input that does not parse is not sent.
  await dialog.getByRole('button', { name: 'Age for bob: 41' }).click()
  const bad = dialog.getByLabel('Edit Age for bob')
  await bad.fill('forty')
  await bad.press('Enter')
  await page.waitForTimeout(800)
  r.check('invalid number is not sent', puts.length === putsBefore)

  // Search matches keys and values; the search text stays after an edit.
  const search = dialog.getByLabel('Search rows')
  await search.fill('lovelace')
  await page.waitForTimeout(200)
  r.check('search matches a value', (await dialog.locator('tbody tr').count()) === 1 && (await dialog.locator('tbody').innerText()).includes('ada'))
  await search.fill('bob')
  await page.waitForTimeout(200)
  r.check('search matches a key', (await dialog.locator('tbody tr').count()) === 1 && (await dialog.locator('tbody').innerText()).includes('bob'))
  await search.fill('lovelace')
  await dialog.getByRole('button', { name: 'Name for ada: Ada Lovelace' }).click()
  const again = dialog.getByLabel('Edit Name for ada')
  await again.fill('Ada L.')
  await again.press('Enter')
  await page.waitForTimeout(800)
  r.check('search text stays after an edit', (await search.inputValue()) === 'lovelace')

  r.check('no page errors', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300))
  await browser.close()
})
