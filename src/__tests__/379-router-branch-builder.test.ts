import { describe, expect, test } from 'bun:test';
import { addRouterRoute, nextRouterCaseRoute, parseRouterRoutes, removeRouterRoute } from '@/lib/router-branches';
import { stepLogo } from '@/lib/app-logos';

describe('dynamic router branches', () => {
  test('parses every configured route without the former eight-port cap', () => {
    const value = Array.from({ length: 14 }, (_, index) => 'case_' + (index + 1)).join(',');
    expect(parseRouterRoutes(value)).toHaveLength(14);
  });

  test('adds a unique case immediately before the fallback route', () => {
    const routes = ['primary', 'case_1', 'secondary'];
    const fallback = 'primary';
    const next = nextRouterCaseRoute(routes, fallback);
    expect(next).toBe('case_3');
    expect(addRouterRoute(routes, next, fallback)).toEqual(['case_1', 'secondary', 'case_3', 'primary']);
  });

  test('does not remove the fallback route or the final remaining route', () => {
    expect(removeRouterRoute(['case_1', 'fallback'], 'fallback', 'fallback')).toEqual(['case_1', 'fallback']);
    expect(removeRouterRoute(['fallback'], 'fallback', 'fallback')).toEqual(['fallback']);
  });

  test('uses a registered local integration icon override only when the asset exists', () => {
    expect(stepLogo('integration_action', { config: { iconUrl: '/integrations/slack.svg' } })).toBe('/integrations/slack.svg');
    expect(stepLogo('integration_action', { config: { iconUrl: 'https://example.com/icon.svg' } })).toBeNull();
  });
});
