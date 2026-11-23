import { test } from 'bun:test'
test('audit', async () => {
  const sdk = await import('@/services/connector-sdk')
  const reg = await import('@/services/connectors/registry')
  const out: string[] = []
  const ms = sdk.list()
  const mk = new Map(ms.map(m => [m.key, m]))
  const conns = reg.listConnectors()
  const keys = new Set(conns.map(c => c.key))
  for (const k of keys) if (!mk.has(k)) out.push('NO MANIFEST for connector ' + k)
  const dup: Record<string,string[]> = {}
  for (const c of conns) (dup[c.key] ||= []).push(c.name)
  for (const [k,v] of Object.entries(dup)) if (v.length>1) out.push('MULTI '+k+' '+v.join('|'))
  for (const m of ms) {
    const ops = reg.listOperations(m.key)
    if (!keys.has(m.key)) { out.push('manifest w/o connector: '+m.key+' ops='+m.operations.length+' auth='+JSON.stringify((m as any).authTypes)); continue }
    for (const o of m.operations) if (!ops.includes(o.key) && !(o as any).runtimeAvailable) out.push(`MISSING OP ${m.key}.${o.key}`)
    for (const op of ops) if (!m.operations.some(o=>o.key===op)) out.push(`UNADVERTISED OP ${m.key}.${op}`)
  }
  console.log(out.join('\n'))
  console.log(Object.keys(ms[0]), JSON.stringify(ms[0]).slice(0,600))
})
