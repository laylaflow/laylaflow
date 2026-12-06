# Observability

What LaylaFlow reports, what to alert on, and what to do when an alert fires.

## What is exposed

Scrape `GET /api/v1/metrics` with `Authorization: Bearer $METRICS_SCRAPE_TOKEN` (required in production; 503 if the token is unset). Scrape every web replica and the worker.

| Metric | Type | Source | Meaning |
|---|---|---|---|
| `laylaflow_http_requests_total{method,status_class}` | counter | process | API requests by method and 2xx/3xx/4xx/5xx |
| `laylaflow_http_request_duration_ms{method}` | histogram | process | API latency |
| `laylaflow_executions_current{state}` | gauge | database | pending, running, waiting, dead_lettered, stale_running |
| `laylaflow_executions_last_hour{outcome}` | gauge | database | failed, completed, timeout in the past hour |
| `laylaflow_oldest_pending_execution_seconds` | gauge | database | age of the oldest queued execution |
| `laylaflow_dead_letter_auto_replays_24h` | gauge | database | automatic replays in 24h |
| `laylaflow_approvals_current{state}` | gauge | database | pending, overdue |
| `laylaflow_offices_paused{cause}` | gauge | database | any, circuit_breaker |
| `laylaflow_operational_metrics_up` | gauge | process | 1 when the database numbers are fresh, 0 when the refresh failed or timed out (3s) |
| `laylaflow_metrics_dropped_series_total` | counter | process | label sets dropped by the 200-series cap per metric |

Database-sourced gauges come from `operational_metrics()` (migration 0236), cached 15s, so every replica reports the same numbers. A failed refresh never fails the scrape; the last numbers stay and `operational_metrics_up` goes to 0.

## Tracing

Every API response carries `traceparent` and `x-request-id` (the trace id). An incoming valid W3C `traceparent` is continued; a malformed one is ignored and a new trace starts. Every log line written during the request includes `traceId`, so one id finds the request in logs and in the caller's system.

## Alert rules (Prometheus)

```yaml
groups:
- name: laylaflow
  rules:
  - alert: LaylaFlowMetricsStale
    expr: laylaflow_operational_metrics_up == 0
    for: 5m
    labels: { severity: page }
    annotations: { summary: "Queue and approval numbers are stale; check database reachability" }
  - alert: LaylaFlowQueueBacklog
    expr: laylaflow_oldest_pending_execution_seconds > 300
    for: 5m
    labels: { severity: page }
    annotations: { summary: "Oldest queued execution is over 5 minutes old; workers are down or saturated" }
  - alert: LaylaFlowStuckExecutions
    expr: laylaflow_executions_current{state="stale_running"} > 0
    for: 10m
    labels: { severity: ticket }
    annotations: { summary: "Running executions have no worker heartbeat for 5+ minutes" }
  - alert: LaylaFlowDeadLetters
    expr: laylaflow_executions_current{state="dead_lettered"} > 10
    for: 15m
    labels: { severity: ticket }
    annotations: { summary: "Dead-lettered executions are accumulating beyond automatic replay" }
  - alert: LaylaFlowFailureRate
    expr: |
      laylaflow_executions_last_hour{outcome="failed"}
        / clamp_min(laylaflow_executions_last_hour{outcome="failed"} + laylaflow_executions_last_hour{outcome="completed"}, 1) > 0.2
    for: 15m
    labels: { severity: page }
    annotations: { summary: "More than 20% of executions in the past hour failed" }
  - alert: LaylaFlowOfficePausedByBreaker
    expr: laylaflow_offices_paused{cause="circuit_breaker"} > 0
    for: 1m
    labels: { severity: ticket }
    annotations: { summary: "An office was paused automatically after an error burst; fix the cause and resume it" }
  - alert: LaylaFlowApprovalsOverdue
    expr: laylaflow_approvals_current{state="overdue"} > 0
    for: 30m
    labels: { severity: ticket }
    annotations: { summary: "Approvals are past their expiry and still pending" }
  - alert: LaylaFlowApi5xx
    expr: |
      sum(rate(laylaflow_http_requests_total{status_class="5xx"}[5m]))
        / clamp_min(sum(rate(laylaflow_http_requests_total[5m])), 0.001) > 0.02
    for: 10m
    labels: { severity: page }
    annotations: { summary: "More than 2% of API requests return 5xx" }
  - alert: LaylaFlowMetricsSeriesDropped
    expr: increase(laylaflow_metrics_dropped_series_total[1h]) > 0
    labels: { severity: ticket }
    annotations: { summary: "A metric label has unbounded values; find and remove it" }
```

## Suggested SLOs

- API availability: 99.9% of requests non-5xx over 30 days.
- API latency: 95% of requests under 500ms (`laylaflow_http_request_duration_ms` buckets).
- Queue latency: oldest pending execution under 60s for 99% of the time.

## Runbook

- **Backlog or stale gauges**: check the worker deployment and logs first, then database reachability. Stale-running rows are recovered by the worker's recovery sweep once it is healthy.
- **Dead letters rising**: auto-replay only retries rows that never started (bounded, with backoff). Rows left after the limit need a person: open the execution, fix the cause, replay it.
- **Office paused by breaker**: the Office page shows the reason. Fix the cause (revoked key, broken integration, bad prompt), then resume. Runs that finished before the resume are ignored.
- **Following one request**: take `x-request-id` from the response and search logs for `traceId`.
