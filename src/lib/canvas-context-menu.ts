/** Keep the menu fully on screen: flip it up/left when it would run past the edge. Pure, for tests. */
export function clampMenuPosition(x: number, y: number, size: { width: number; height: number }, viewport: { width: number; height: number }, margin = 8): { left: number; top: number } {
  const left = x + size.width + margin > viewport.width ? Math.max(margin, x - size.width) : x
  const top = y + size.height + margin > viewport.height ? Math.max(margin, y - size.height) : y
  return { left, top }
}
