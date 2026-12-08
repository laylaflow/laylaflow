import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

describe('application and workspace error boundaries', () => {
  test('Canvas and Virtual Office are isolated inside the app shell', () => {
    const shell = readFileSync('src/components/layout/app-shell.tsx', 'utf8')
    expect(shell).toContain('WorkspaceErrorBoundary workspaceName={workspaceNameForPage(currentPage)}')
    expect(shell).toContain("if (page === 'office') return 'Virtual Office'")
    expect(shell).toContain("if (page === 'canvas') return 'Workflow Canvas'")
  })

  test('the Node Inspector has its own boundary in both desktop and mobile layouts', () => {
    const canvas = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
    expect(canvas.match(/workspaceName="Node Inspector"/g)?.length).toBe(2)
  })

  test('Next.js route, root and global failures have safe recovery UI', () => {
    for (const file of ['src/app/app/error.tsx', 'src/app/error.tsx', 'src/app/global-error.tsx']) {
      const source = readFileSync(file, 'utf8')
      expect(source).toContain('Try again')
      expect(source).toContain('role="alert"')
      expect(source).not.toContain('error.stack')
      expect(source).not.toContain('error.message')
    }
  })

  test('workspace fallback does not render exception messages or stacks', () => {
    const source = readFileSync('src/components/ui/workspace-error-boundary.tsx', 'utf8')
    expect(source).toContain('getDerivedStateFromError')
    expect(source).toContain('componentDidCatch')
    expect(source).toContain('retryVersion')
    expect(source).not.toContain('{error.message}')
    expect(source).not.toContain('{error.stack}')
  })
})
