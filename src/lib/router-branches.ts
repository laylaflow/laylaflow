export function parseRouterRoutes(value: unknown): string[] {
  const raw = typeof value === 'string' ? value : '';
  const routes = [...new Set(raw.split(',').map((route) => route.trim()).filter(Boolean))];
  return routes.length > 0 ? routes : ['primary', 'secondary'];
}

export function nextRouterCaseRoute(routes: string[], fallbackRoute: string): string {
  const caseCount = routes.filter((route) => route !== fallbackRoute).length;
  let caseNumber = caseCount + 1;
  let candidate = 'case_' + caseNumber;
  while (routes.includes(candidate)) {
    caseNumber += 1;
    candidate = 'case_' + caseNumber;
  }
  return candidate;
}

export function addRouterRoute(
  routes: string[],
  route: string,
  fallbackRoute: string
): string[] {
  if (!route || routes.includes(route)) return routes;
  const nonFallbackRoutes = routes.filter((item) => item !== fallbackRoute);
  return routes.includes(fallbackRoute)
    ? [...nonFallbackRoutes, route, fallbackRoute]
    : [...routes, route];
}

export function removeRouterRoute(
  routes: string[],
  route: string,
  fallbackRoute: string
): string[] {
  if (route === fallbackRoute || routes.length <= 1 || !routes.includes(route)) return routes;
  return routes.filter((item) => item !== route);
}
