/**
 * Names a template reference may never read. One list, shared by the engine's template resolver and the "Insert data"
 * picker, so the picker never offers what the engine would refuse.
 */
const BLOCKED_PATH_SEGMENT = /(?:^__proto__$|^constructor$|^prototype$|secret|password|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|credential)/i

export function isBlockedPathSegment(segment: string): boolean {
  return BLOCKED_PATH_SEGMENT.test(segment)
}
