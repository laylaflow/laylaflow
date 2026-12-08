/**
 * Some apps have many operations (Facebook Pages has 27). Connectors can tag each operation with a
 * `group` ("Posts", "Videos", ...) so the picker shows them under headings instead of one long list.
 * Operations without a group keep their order under no heading, so every other app looks the same as before.
 */
export interface GroupedOperations<T> { group: string | null; operations: T[] }

export function groupOperations<T extends { group?: string }>(operations: T[]): Array<GroupedOperations<T>> {
  const out: Array<GroupedOperations<T>> = []
  for (const operation of operations) {
    const group = operation.group?.trim() || null
    const last = out.find(entry => entry.group === group)
    if (last) last.operations.push(operation)
    else out.push({ group, operations: [operation] })
  }
  return out
}
