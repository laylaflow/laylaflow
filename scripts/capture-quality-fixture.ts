/**
 * Capture a real model run as a quality-eval fixture.
 *
 *   bun scripts/capture-quality-fixture.ts <spec.json> --model gpt-4o-mini            # dry run: shows the plan, calls nothing
 *   OPENAI_API_KEY=... bun scripts/capture-quality-fixture.ts <spec.json> --model gpt-4o-mini --confirm
 *
 * The spec is { id, task, tools: [{ name, result | error }], expect: { requiredTools, maxToolCalls, requiredFacts, ... } }.
 * A real run spends real money (at most CAPTURE_MAX_ITERATIONS provider calls), so nothing is sent without --confirm.
 * The tools are canned: no real system is touched. The result is written to src/services/agent-eval-recorded/<id>.json,
 * never over an existing file, and only after it passes the same validation (including the credential scan) as any recording.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CaptureSpec } from '../src/services/agent-eval-capture'

// The agent loop's module graph checks that database settings exist when it is imported, although a capture never
// touches a database (the tools are canned). Placeholders satisfy that check; they are never used to connect anywhere.
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:1'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'capture-placeholder'
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'capture-placeholder'

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

async function main(): Promise<number> {
  const { captureQualityFixture, CAPTURE_MAX_ITERATIONS } = await import('../src/services/agent-eval-capture')
  const { RECORDED_FIXTURE_DIR } = await import('../src/services/agent-eval-recorded')
  const specPath = process.argv[2]
  const model = arg('--model')
  const confirm = process.argv.includes('--confirm')
  if (!specPath || specPath.startsWith('--') || !model) { console.error('Usage: bun scripts/capture-quality-fixture.ts <spec.json> --model <model> [--confirm] [--out <dir>]'); return 2 }
  let spec: CaptureSpec
  try { spec = JSON.parse(readFileSync(specPath, 'utf8')) as CaptureSpec } catch { console.error(`Could not read ${specPath} as JSON`); return 2 }

  console.log(`Capture plan: fixture "${spec.id}", model ${model}, up to ${CAPTURE_MAX_ITERATIONS} provider calls, ${spec.tools?.length ?? 0} canned tools.`)
  if (!confirm) { console.log('Dry run: nothing was sent. Add --confirm to run it for real (this spends money).'); return 0 }
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) { console.error('OPENAI_API_KEY is not set'); return 2 }

  const result = await captureQualityFixture({ spec, config: { provider: 'openai', model, apiKey, maxTokens: 1024 } })
  if ('error' in result) { console.error(result.error); return 1 }
  const outDir = arg('--out') ?? RECORDED_FIXTURE_DIR
  mkdirSync(outDir, { recursive: true })
  const file = join(outDir, `${result.fixture.id}.json`)
  try { writeFileSync(file, `${JSON.stringify(result.fixture, null, 2)}\n`, { flag: 'wx' }) } catch { console.error(`${file} already exists or cannot be written; nothing was overwritten`); return 1 }
  console.log(`Recorded ${result.fixture.turns.length} turns in ${result.providerCalls} provider calls -> ${file}`)
  console.log('Read it before committing it: it holds the model\'s real text.')
  return 0
}

main().then(code => process.exit(code), error => { console.error(error instanceof Error ? error.message : 'Capture failed'); process.exit(1) })
