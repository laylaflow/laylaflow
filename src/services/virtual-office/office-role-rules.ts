/** True when a node config makes the step act in a connected app (it carries an app block). */
export function configHasApp(config: unknown): boolean {
  if (!config || typeof config !== 'object') return false
  const app = (config as Record<string, unknown>).app
  return Boolean(app) && typeof app === 'object'
}
