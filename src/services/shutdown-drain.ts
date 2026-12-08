/**
 * Shutdown drain: wait for running work, then ask what is left to stop.
 *
 * Kept free of database and queue imports so the timing rules can be tested on their own.
 */
export async function drainActive(
  active: ReadonlySet<string>,
  abort: (id: string) => void,
  patientMs: number,
  totalMs: number,
  onAbort?: (count: number) => void,
  pollMs = 100,
): Promise<string[]> {
  const started = Date.now()
  const waitUntil = async (until: number) => {
    while (active.size > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, pollMs))
  }
  await waitUntil(started + Math.max(0, patientMs))
  if (active.size > 0) {
    onAbort?.(active.size)
    for (const id of [...active]) abort(id)
    await waitUntil(started + Math.max(patientMs, totalMs))
  }
  return [...active]
}
