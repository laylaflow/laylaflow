/**
 * Run the live-model agent evals.
 *
 *   bun scripts/run-live-evals.ts --model gpt-4o-mini                      # dry run: prints the plan, sends nothing
 *   OPENAI_API_KEY=... bun scripts/run-live-evals.ts --model gpt-4o-mini --confirm
 *
 * Options: --provider openai|anthropic|local (default openai)  --base-url <url> (for local or compatible providers)
 *          --repeats N (1-5, default 3)  --only <id or category>  --min-rate 0.8  --out <report.json>  --confirm
 *
 * The key comes from LIVE_EVAL_API_KEY, or OPENAI_API_KEY / ANTHROPIC_API_KEY by provider. Real runs spend real money:
 * at most cases x repeats x 8 provider calls, each capped at 24,000 tokens per run. Exit code 1 when a threshold is missed.
 */
import { writeFileSync } from 'node:fs'

// The agent loop's module graph checks that database settings exist when it is imported; a live eval never touches a
// database (the tools are canned), so placeholders satisfy the check and are never used to connect anywhere.
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:1'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'eval-placeholder'
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'eval-placeholder'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined }

async function main(): Promise<number> {
  const { LIVE_EVAL_CASES } = await import('../src/services/agent-eval-live-suite')
  const { runLiveSuite, formatLiveReport, liveThresholdMisses, validateLiveCases, LIVE_MAX_ITERATIONS, LIVE_TOKEN_CEILING } = await import('../src/services/agent-eval-live')
  const model = arg('--model')
  const provider = (arg('--provider') ?? 'openai') as 'openai' | 'anthropic' | 'local'
  const repeats = Math.min(5, Math.max(1, Math.trunc(Number(arg('--repeats') ?? 3)) || 3))
  const minRate = Number(arg('--min-rate') ?? 0.8)
  const only = arg('--only')
  if (!model) { console.error('Usage: bun scripts/run-live-evals.ts --model <model> [--provider openai|anthropic|local] [--repeats 3] [--only <id|category>] [--confirm]'); return 2 }
  if (!['openai', 'anthropic', 'local'].includes(provider)) { console.error('--provider must be openai, anthropic or local'); return 2 }
  if (!(minRate > 0 && minRate <= 1)) { console.error('--min-rate must be above 0 and at most 1'); return 2 }

  const problems = validateLiveCases(LIVE_EVAL_CASES)
  if (problems.length) { console.error(`The case suite is invalid:\n${problems.join('\n')}`); return 2 }
  const cases = only ? LIVE_EVAL_CASES.filter(item => item.id === only || item.category === only) : LIVE_EVAL_CASES
  if (cases.length === 0) { console.error(`No case or category matches "${only}"`); return 2 }

  const maxCalls = cases.reduce((sum, item) => sum + repeats * Math.max(LIVE_MAX_ITERATIONS, item.expect.maxToolCalls + 2), 0)
  console.log(`Plan: ${cases.length} cases x ${repeats} runs on ${provider}/${model}. Up to ${maxCalls} provider calls, each run capped at ${LIVE_TOKEN_CEILING} tokens.`)
  if (!process.argv.includes('--confirm')) { console.log('Dry run: nothing was sent. Add --confirm to run it for real (this spends money).'); return 0 }
  const apiKey = process.env.LIVE_EVAL_API_KEY ?? (provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY)
  if (!apiKey) { console.error('No API key: set LIVE_EVAL_API_KEY (or OPENAI_API_KEY / ANTHROPIC_API_KEY)'); return 2 }

  const report = await runLiveSuite(cases, { provider, model, apiKey, baseUrl: arg('--base-url'), maxTokens: 1024, temperature: 0 }, { repeats, onProgress: line => console.log(line) })
  console.log(formatLiveReport(report, minRate))
  const out = arg('--out')
  if (out) { writeFileSync(out, `${JSON.stringify({ ranAt: new Date().toISOString(), ...report }, null, 2)}\n`); console.log(`Report written to ${out}`) }
  return liveThresholdMisses(report, minRate).length === 0 ? 0 : 1
}

main().then(code => process.exit(code), error => { console.error(error instanceof Error ? error.message : 'Live evals failed'); process.exit(1) })
