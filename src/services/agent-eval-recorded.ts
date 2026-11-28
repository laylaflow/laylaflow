import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseQualityFixture, type QualityFixture } from './agent-eval-quality'

/** Directory holding fixtures captured from real model runs (see scripts/capture-quality-fixture.ts). */
export const RECORDED_FIXTURE_DIR = 'src/services/agent-eval-recorded'

/** Load and validate every recorded fixture. A file that does not validate is reported, never silently skipped. */
export function loadRecordedFixtures(dir: string = RECORDED_FIXTURE_DIR): { fixtures: QualityFixture[]; errors: string[] } {
  let files: string[] = []
  try { files = readdirSync(dir).filter(name => name.endsWith('.json')).sort() } catch { return { fixtures: [], errors: [] } }
  const fixtures: QualityFixture[] = []
  const errors: string[] = []
  for (const file of files) {
    let raw: unknown
    try { raw = JSON.parse(readFileSync(join(dir, file), 'utf8')) } catch { errors.push(`${file}: not valid JSON`); continue }
    const parsed = parseQualityFixture(raw)
    if ('error' in parsed) { errors.push(`${file}: ${parsed.error}`); continue }
    if (parsed.fixture.origin !== 'recorded') { errors.push(`${file}: only recorded fixtures belong here`); continue }
    if (`${parsed.fixture.id}.json` !== file) { errors.push(`${file}: the file name must match the fixture id`); continue }
    fixtures.push(parsed.fixture)
  }
  return { fixtures, errors }
}
