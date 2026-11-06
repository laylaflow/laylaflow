import { execFileSync } from 'node:child_process'

export function collectProcessDescendants(rootPid, processTable) {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0) {
    throw new Error('Worker root PID must be a positive safe integer')
  }
  const children = new Map()
  for (const line of String(processTable).split('\n')) {
    const match = /^\\s*(\\d+)\\s+(\\d+)\\s*$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    const ppid = Number(match[2])
    const list = children.get(ppid) || []
    list.push(pid)
    children.set(ppid, list)
  }

  const descendants = []
  const queue = [{ pid: rootPid, depth: 0 }]
  const visited = new Set([rootPid])
  while (queue.length) {
    const current = queue.shift()
    for (const childPid of children.get(current.pid) || []) {
      if (visited.has(childPid)) continue
      visited.add(childPid)
      descendants.push({ pid: childPid, depth: current.depth + 1 })
      queue.push({ pid: childPid, depth: current.depth + 1 })
    }
  }
  return descendants.sort((a, b) => b.depth - a.depth || b.pid - a.pid)
}

function processIsAlive(pid) {
  try {
    const state = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim()
    // A killed orphan can remain briefly as a zombie until its parent reaps it.
    // Zombies no longer execute work and must not make shutdown appear hung.
    return Boolean(state) && !/^[ZX]/.test(state)
  } catch (error) {
    if (error?.status === 1) return false
    throw error
  }
}

export function stopProcessTree(rootPid) {
  const processTable = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' })
  const descendants = collectProcessDescendants(rootPid, processTable)
  const targets = [...descendants.map(item => item.pid), rootPid]
  for (const pid of targets) {
    try { process.kill(pid, 'SIGKILL') }
    catch (error) { if (error?.code !== 'ESRCH') throw error }
  }

  const waitBuffer = new Int32Array(new SharedArrayBuffer(4))
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (targets.every(pid => !processIsAlive(pid))) return
    Atomics.wait(waitBuffer, 0, 0, 100)
  }
  const remaining = targets.filter(processIsAlive)
  if (remaining.length) throw new Error(`Worker process tree did not stop: ${remaining.join(', ')}`)
}
