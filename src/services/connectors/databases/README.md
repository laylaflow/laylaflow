Database connectors (Postgres, MySQL, Redis; MongoDB would reuse the same guards).

These speak a database wire protocol, not HTTP, so they live outside the HTTP connector folder and
its transport conformance tests. Each one must: connect only to public hosts with the address pinned
after DNS resolution, require TLS, bound connect/statement time and result size, keep reads read-only,
pass values as parameters, and keep writes to one narrow operation meant to sit behind Human Approval.
