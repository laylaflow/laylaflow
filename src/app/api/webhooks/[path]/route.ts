// Next.js requires a dynamic route segment for /api/webhooks/{path}; the root
// route alone only matches /api/webhooks. Share the same ingress implementation
// so body limits, rate limiting, signature verification, and deduplication stay identical.
export { POST } from '../route'
