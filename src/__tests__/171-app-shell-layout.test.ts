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

  test('never renders a protected dashboard through the unauthenticated branch', () => {
    expect(appShell).toContain('if (!isAuthenticated && !isAuth)')
    expect(appShell).toContain('<LoginPage />')
    expect(appShell).toContain('if (isAuth)')
    expect(appShell).not.toContain('if (!isAuthenticated || isAuth)')
  })

  test('uses a standalone dark sidebar with distinctive feature icon colours', () => {
    expect(sidebar).toContain('bg-[#111827]')
    expect(sidebar).toContain("bg-[#29234B] text-white")
    expect(sidebar).toContain('NAV_ICON_STYLES[item.page]')
    for (const feature of ['dashboard:', 'canvas:', 'office:', "'execution-history':", "'agent-playground':", 'integrations:', "'knowledge-base':"]) {
      expect(sidebar).toContain(feature)
    }
  })

  test('keeps the navigation inside the available sidebar height and scrollable', () => {
    expect(sidebar).toContain('min-h-0 flex-1 overflow-hidden')
    expect(sidebar).toContain('flex min-h-9 items-center')
    expect(sidebar).toContain('flex h-7 w-7')
    expect(sidebar).toContain('flex flex-col gap-0.5')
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

describe('canvas pages keep the sidebar', () => {
  const canvasEditor = fs.readFileSync(path.join(process.cwd(), 'src/components/canvas/canvas-editor.tsx'), 'utf8')
  test('canvas branch renders the sidebar and offsets the editor on large screens', () => {
    const branch = appShell.slice(appShell.indexOf('if (isCanvas)'), appShell.indexOf('if (isCanvas)') + 1500)
    expect(branch).toContain('<Sidebar />')
    expect(branch).toContain('lg:ml-[260px]')
    expect(branch).toContain('lg:ml-[68px]')
  })
  test('editor root fits beside the sidebar instead of forcing full screen width', () => {
    expect(canvasEditor).toContain('h-screen w-full min-w-0 flex flex-col overflow-hidden bg-white')
    expect(canvasEditor).not.toContain('h-screen w-screen flex flex-col')
  })
})
