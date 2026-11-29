import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('Office first-run setup and standup cards', () => {
  const page = read('src/components/virtual-office/virtual-office-page.tsx')
  const setup = read('src/components/virtual-office/office-setup-card.tsx')
  const standup = read('src/components/virtual-office/office-standup-card.tsx')

  test('both cards are mounted on the floor for owners and admins only', () => {
    expect(page).toContain('<OfficeSetupCard canManage={canManageOffice}')
    expect(page).toContain('<OfficeStandupCard canManage={canManageOffice}')
    expect(setup).toContain('if (!canManage')
    expect(standup).toContain('if (!canManage) return null')
  })

  test('setup card reuses the existing starter pack endpoints and hides when done', () => {
    expect(setup).toContain('/api/v1/virtual-office/packs')
    expect(setup).toContain('steps.every(step => step.done)')
  })

  test('standup card renders numbers from the digest API, not its emoji summary text', () => {
    expect(standup).toContain('/api/v1/virtual-office/standup')
    expect(standup).not.toContain('digest.summary')
  })
})
