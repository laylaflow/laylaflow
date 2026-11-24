import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const appShell = fs.readFileSync(path.join(root, 'src/components/layout/app-shell.tsx'), 'utf8')
const sidebar = fs.readFileSync(path.join(root, 'src/components/layout/sidebar.tsx'), 'utf8')
const dashboard = fs.readFileSync(path.join(root, 'src/components/dashboard/dashboard-page.tsx'), 'utf8')

describe('shared application workspace layout', () => {
  test('keeps the signed-in content area width-safe beside the fixed sidebar', () => {
    expect(appShell).toContain('min-w-0 w-full flex-1')
    expect(appShell).toContain('lg:ml-[260px]')
    expect(appShell).toContain('lg:ml-[68px]')
    expect(appShell).toContain('overflow-x-hidden')
  })

  test('does not report login success or navigate when session restoration fails', () => {
    const store = fs.readFileSync(path.join(root, 'src/lib/store.ts'), 'utf8')
    const loginPage = fs.readFileSync(path.join(root, 'src/components/auth/login-page.tsx'), 'utf8')
    expect(store).toContain('const authenticated = get().isAuthenticated')
    expect(store).toContain('return authenticated')
    expect(loginPage).toContain("useAppStore.getState().initError")
  })

  test('never renders a protected dashboard through the unauthenticated branch', () => {
    expect(appShell).toContain('if (!isAuthenticated && !isAuth)')
    expect(appShell).toContain('<LoginPage />')
    expect(appShell).toContain('if (isAuth)')
    expect(appShell).not.toContain('if (!isAuthenticated || isAuth)')
  })

  test('exposes an accessible persistent sidebar with grouped navigation', () => {
    expect(sidebar).toContain('aria-label="Primary navigation"')
    expect(sidebar).toContain("data-sidebar-state={sidebarOpen ? 'expanded' : 'collapsed'}")
    for (const label of ['Workspace', 'Projects', 'Platform', 'Resources', 'Settings']) {
      expect(sidebar).toContain(`label: '${label}'`)
    }
    expect(sidebar).toContain('section.items.map')
  })

  test('dashboard content uses one bounded workspace container without nested full-screen main', () => {
    expect(dashboard).toContain('max-w-[1440px]')
    expect(dashboard).toContain('w-full')
    expect(dashboard).toContain('min-w-0')
    expect(dashboard).not.toContain('min-h-screen bg-slate-50')
    expect(dashboard).not.toContain('<main className=')
  })
})
