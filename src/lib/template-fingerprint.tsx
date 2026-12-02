// ===== Template fingerprints — deterministic glyph art from real graphs =====
//
// Each template's actual node/edge JSON is compressed into a small SVG
// "fingerprint": nodes become dots colored by type family, edges become
// faint curves. The same template always produces the same glyph, and
// different topologies produce visibly different shapes — 243 real
// workflows, 243 real shapes. Server-side only, zero client JS.

import type { WorkflowDefinition } from '@/lib/types'

interface FingerprintDot {
  x: number
  y: number
  color: string
}

export interface FingerprintGeometry {
  width: number
  height: number
  /** One merged path string for every link — a single SVG element on the page. */
  linkPath: string
  /** Dots grouped by color so each group shares one fill attribute. */
  dotGroups: Array<{ color: string; points: Array<[number, number]> }>
}

/** Node-type → hue family, aligned with the product's node color language. */
const HUE: Record<string, string> = {
  webhook_trigger: '#a78bfa',
  manual_trigger: '#a78bfa',
  schedule_trigger: '#a78bfa',
  event_trigger: '#a78bfa',
  set_variable: '#2dd4bf',
  http_request: '#34d399',
  spreadsheet: '#4ade80',
  openai_completion: '#fbbf24',
  ai_agent: '#fbbf24',
  rag_query: '#f472b6',
  human_approval: '#fb923c',
  router: '#a3e635',
  condition: '#facc15',
  slack_message: '#c084fc',
  gmail_send: '#f87171',
  whatsapp_message: '#f87171',
  integration_action: '#fb7185',
  sub_workflow: '#60a5fa',
  delay: '#94a3b8',
  code: '#22d3ee',
  formula: '#2dd4bf',
  github: '#94a3b8',
  calendar_event: '#818cf8',
}

const FALLBACK_HUE = '#94a3b8'

const CELL = 6
const PAD = 4

/** Merge near-equal coordinates into ordered buckets (keeps layouts stable). */
function bucket(values: number[], gap: number, cap: number): number[] {
  const sorted = [...new Set(values)].sort((a, b) => a - b)
  const out: number[] = []
  for (const v of sorted) {
    if (out.length === 0 || v - out[out.length - 1] > gap) out.push(v)
    else if (out.length >= cap) break
  }
  // Cap buckets by merging the smallest gaps.
  while (out.length > cap) {
    let minI = 0
    let minGap = Infinity
    for (let i = 0; i < out.length - 1; i++) {
      const g = out[i + 1] - out[i]
      if (g < minGap) { minGap = g; minI = i }
    }
    out.splice(minI, 2, Math.round((out[minI] + out[minI + 1]) / 2))
  }
  return out
}

function nearestBucketIndex(buckets: number[], v: number): number {
  let best = 0
  let bestDist = Infinity
  for (let i = 0; i < buckets.length; i++) {
    const d = Math.abs(buckets[i] - v)
    if (d < bestDist) { bestDist = d; best = i }
  }
  return best
}

/** Deterministic sub-pixel jitter so stacked nodes stay visible. */
function jitter(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453
  return (x - Math.floor(x) - 0.5) * 1.8
}

export function fingerprintGeometry(def: WorkflowDefinition): FingerprintGeometry {
  const xs = bucket(def.nodes.map(n => n.position.x), 200, 10)
  const ys = bucket(def.nodes.map(n => n.position.y), 180, 7)
  const width = xs.length * CELL + PAD * 2
  const height = ys.length * CELL + PAD * 2

  const dots: FingerprintDot[] = def.nodes.map((n, i) => ({
    x: PAD + nearestBucketIndex(xs, n.position.x) * CELL + jitter(i + 1) + CELL / 2,
    y: PAD + nearestBucketIndex(ys, n.position.y) * CELL + jitter(i + 57) + CELL / 2,
    color: HUE[n.type] || FALLBACK_HUE,
  }))

  const nodeIndex = new Map(def.nodes.map((n, i) => [n.id, i]))
  const seen = new Set<string>()
  const segments: string[] = []
  for (const edge of def.edges) {
    const a = nodeIndex.get(edge.source)
    const b = nodeIndex.get(edge.target)
    if (a === undefined || b === undefined || a === b) continue
    const p = dots[a]
    const q = dots[b]
    // Gentle perpendicular bow so parallel lanes read as curves.
    const mx = (p.x + q.x) / 2
    const my = (p.y + q.y) / 2
    const dx = q.x - p.x
    const dy = q.y - p.y
    const len = Math.max(Math.hypot(dx, dy), 0.001)
    const bow = 1.8
    const cx = Math.round(mx - (dy / len) * bow)
    const cy = Math.round(my + (dx / len) * bow)
    const x1 = Math.round(p.x)
    const y1 = Math.round(p.y)
    const x2 = Math.round(q.x)
    const y2 = Math.round(q.y)
    // Bucketed coordinates collapse parallel lanes onto identical curves.
    const key = `${x1},${y1},${cx},${cy},${x2},${y2}`
    if (seen.has(key)) continue
    seen.add(key)
    segments.push(`M${x1} ${y1}Q${cx} ${cy} ${x2} ${y2}`)
  }

  const groups = new Map<string, Array<[number, number]>>()
  for (const d of dots) {
    const list = groups.get(d.color) || []
    list.push([Math.round(d.x * 10) / 10, Math.round(d.y * 10) / 10])
    groups.set(d.color, list)
  }

  return {
    width,
    height,
    linkPath: segments.join(''),
    dotGroups: [...groups].map(([color, points]) => ({ color, points })),
  }
}

export function TemplateFingerprint({ def, className }: { def: WorkflowDefinition; className?: string }) {
  const g = fingerprintGeometry(def)
  return (
    <svg
      viewBox={`0 0 ${g.width} ${g.height}`}
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path d={g.linkPath} fill="none" stroke="rgba(148,163,184,0.35)" strokeWidth="0.7" />
      {g.dotGroups.map(group => (
        <g key={group.color} fill={group.color}>
          {group.points.map((p, i) => (
            <circle key={i} cx={p[0]} cy={p[1]} r="2.1" />
          ))}
        </g>
      ))}
    </svg>
  )
}
