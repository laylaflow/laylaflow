import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'

// Connections are created through owner/admin-only token routes, so every Build with AI
// entry point must render only for owners and admins. Members previously saw the button,
// submitted the form and got a generic failure.
describe('Build with AI entry points are limited to owners and admins', () => {
  const canvas = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')
  const project = readFileSync('src/components/settings/project-page.tsx', 'utf8')

  test('the role check is defined from the store for owners and admins only', () => {
    const definition = "useAppStore(s => s.user?.role === 'owner' || s.user?.role === 'admin')"
    expect(canvas).toContain(`const canBuildWithAi = ${definition}`)
    expect(project).toContain(`const canBuildWithAi = ${definition}`)
  })

  test('the toolbar button, the More menu item and the project button are all gated', () => {
    expect(canvas).toMatch(/\{canBuildWithAi && <button[^\n]*data-testid="action-build-with-ai"/)
    expect(canvas).toMatch(/\{canBuildWithAi && <DropdownMenuItem[^\n]*data-testid="more-build-with-ai"/)
    expect(project).toMatch(/\{canBuildWithAi && <Button[^\n]*data-testid="project-build-with-ai"/)
  })

  test('no ungated Build with AI trigger remains', () => {
    expect(canvas).not.toMatch(/(?<!canBuildWithAi && )<button[^\n]*data-testid="action-build-with-ai"/)
    expect(canvas).not.toMatch(/(?<!canBuildWithAi && )<DropdownMenuItem onSelect=\{\(\) => setConnectOpen\(true\)\} data-testid="more-build-with-ai"/)
    expect(project).not.toMatch(/(?<!canBuildWithAi && )<Button[^\n]*data-testid="project-build-with-ai"/)
  })
})
