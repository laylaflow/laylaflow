import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

describe('dependency and container security automation', () => {
  test('security workflow audits Bun lockfile and scans secrets/configuration', () => {
    const workflow = readFileSync('.github/workflows/security-audit.yml', 'utf8')
    expect(workflow).toContain('bun run security:audit')
    expect(workflow).toContain('scanners: vuln,secret,misconfig')
    expect(workflow).toContain('severity: HIGH,CRITICAL')
    expect(workflow).toContain('workflow_dispatch')
  })

  test('Dependabot tracks Bun, Docker, Compose and GitHub Actions', () => {
    const config = readFileSync('.github/dependabot.yml', 'utf8')
    for (const ecosystem of ['bun', 'docker', 'docker-compose', 'github-actions']) expect(config).toContain(`package-ecosystem: ${ecosystem}`)
  })

  test('runtime container is non-root and Compose drops privileges/capabilities', () => {
    const dockerfile = readFileSync('Dockerfile', 'utf8')
    const compose = readFileSync('docker-compose.yml', 'utf8')
    expect(dockerfile).toContain('USER laylaflow')
    expect(compose.match(/no-new-privileges:true/g)?.length).toBeGreaterThanOrEqual(3)
    expect(compose.match(/cap_drop:/g)?.length).toBe(2)
    expect(compose).toContain('- ALL')
  })
})
