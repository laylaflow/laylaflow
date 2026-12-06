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
    for (const label of ['Workspace', 'Build', 'AI & Governance', 'Settings']) {
      expect(sidebar).toContain(`label: '${label}'`)
    }
    expect(sidebar).toContain('section.items.map')
  })

  test('the four nav groups are collapsible and remember their state', () => {
    // Every destination stays reachable: each page id appears exactly once across the groups.
    const pageIds = [...sidebar.matchAll(/page: '([a-z-]+)'/g)].map(match => match[1])
    expect(new Set(pageIds).size).toBe(pageIds.length)
    // Group headers are real buttons with disclosure semantics.
    expect(sidebar).toContain('aria-expanded={groupOpen}')
    expect(sidebar).toContain('aria-controls={itemsId}')
    expect(sidebar).toContain('toggleGroup(section.id)')
    // The collapse state persists in localStorage and is restored on mount.
    expect(sidebar).toContain("localStorage.getItem(COLLAPSED_GROUPS_KEY)")
    // The group holding the active page never collapses away.
    expect(sidebar).toContain('holdsActivePage')
    expect(sidebar).toContain('|| holdsActivePage')
    // In the icon rail the groups always render their items.
    expect(sidebar).toContain('groupOpen && (')
  })

  test('dashboard content uses one bounded workspace container without nested full-screen main', () => {
    expect(dashboard).toContain('max-w-[1440px]')
    expect(dashboard).toContain('w-full')
    expect(dashboard).toContain('min-w-0')
    expect(dashboard).not.toContain('min-h-screen bg-slate-50')
    expect(dashboard).not.toContain('<main className=')
  })
})

describe('Canvas is an independent full-screen workspace', () => {
  const canvasEditor = fs.readFileSync(path.join(process.cwd(), 'src/components/canvas/canvas-editor.tsx'), 'utf8')
  const canvasSidebar = fs.readFileSync(path.join(process.cwd(), 'src/components/canvas/canvas-sidebar.tsx'), 'utf8')

  test('Canvas renders as an overlay above a mounted dashboard and keeps its own navigation', () => {
    const branch = appShell.slice(appShell.indexOf('if (isCanvasWorkspace)'), appShell.indexOf('if (isCanvasWorkspace)') + 1800)
    expect(appShell).toContain('data-testid="canvas-overlay"')
    expect(appShell).toContain('{isCanvasWorkspace ? <DashboardPage /> : <PageRenderer />}')
    expect(appShell).toContain('data-testid="dashboard-sidebar-overlay"')
    expect(appShell).toContain('<CanvasSidebar')
    expect(appShell).toContain('dashboardSidebarVisible')
    expect(appShell).toContain('fixed inset-0 z-50 flex h-screen w-screen')
  })

  test('all eight workspace destinations live in the Canvas sidebar, not the dashboard sidebar', () => {
    for (const page of ['mcp-servers', 'knowledge-base', 'data-stores', 'variables', 'execution-history', 'conversations', 'credentials', 'api-tokens']) {
      expect(canvasSidebar).toContain("'" + page + "'")
      expect(sidebar).not.toContain("page: '" + page + "'")
    }
  })

  test('Canvas exposes dashboard sidebar toggle and dashboard exit controls', () => {
    expect(canvasSidebar).toContain("navigate('dashboard')")
    expect(canvasSidebar).toContain('toggleCanvasSidebar')
    expect(canvasSidebar).toContain('onToggleDashboardSidebar')
    expect(canvasSidebar).toContain('aria-expanded={dashboardSidebarVisible}')
    expect(canvasSidebar).toContain('Show dashboard sidebar')
    expect(canvasSidebar).toContain('Hide dashboard sidebar')
    expect(canvasSidebar).toContain('aria-label="Return to dashboard"')
    expect(canvasSidebar).toContain('aria-label={collapsed ?')
  })

  test('execution details stay inside Canvas only when opened from Canvas executions', () => {
    expect(appShell).toContain("currentPage === 'execution-detail' && previousPage === 'execution-history'")
  })

  test('Canvas workspace routing includes its editor and all eight destinations', () => {
    for (const page of ['canvas', 'mcp-servers', 'knowledge-base', 'data-stores', 'variables', 'execution-history', 'conversations', 'credentials', 'api-tokens']) {
      expect(appShell).toContain("'" + page + "'")
    }
  })

  test('editor root remains width-safe inside the Canvas workspace', () => {
    expect(canvasEditor).toContain('h-screen w-full min-w-0 flex flex-col overflow-hidden bg-white')
    expect(canvasEditor).not.toContain('h-screen w-screen flex flex-col')
  })
})
