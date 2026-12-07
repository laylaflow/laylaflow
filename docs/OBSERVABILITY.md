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
| `laylaflow_ai_tokens_last_hour` | gauge | database | AI tokens used by all organizations in the past hour |
| `laylaflow_ai_cost_microusd_last_hour` | gauge | database | Estimated AI cost in millionths of a dollar in the past hour |
| `laylaflow_ai_requests_last_hour{outcome}` | gauge | database | AI calls that completed or failed in the past hour |
| `laylaflow_ai_outcome_unknown` | gauge | database | AI calls whose provider outcome is still unknown (cost may be unbilled or double counted) |
| `laylaflow_steps_last_hour{outcome}` | gauge | database | Workflow steps that succeeded or errored in the past hour |
| `laylaflow_step_retries_last_hour` | gauge | database | Total step retries in the past hour |
| `laylaflow_step_avg_duration_ms_last_hour` | gauge | database | Average step duration in the past hour |
| `laylaflow_integration_steps_last_hour{integration,outcome}` | gauge | database | Steps per integration, error versus ok, for the 20 most failing integrations |
| `laylaflow_credentials_current{state}` | gauge | database | Credentials marked invalid, or whose token refresh is failing |
| `laylaflow_operational_metrics_up` | gauge | process | 1 when the database numbers are fresh, 0 when the refresh failed or timed out (3s) |
| `laylaflow_metrics_dropped_series_total` | counter | process | label sets dropped by the 200-series cap per metric |

Database-sourced gauges come from `operational_metrics()` (migration 0236), cached 15s, so every replica reports the same numbers. A failed refresh never fails the scrape; the last numbers stay and `operational_metrics_up` goes to 0.

## Tracing

Every API response carries `traceparent` and `x-request-id` (the trace id). An incoming valid W3C `traceparent` is continued; a malformed one is ignored and a new trace starts. Every log line written during the request includes `traceId`, so one id finds the request in logs and in the caller's system.

### Span export (OpenTelemetry, optional)

Off by default. Set `OTEL_EXPORTER_OTLP_ENDPOINT` (the collector base URL, `/v1/traces` is added) or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` on the web and worker services to turn it on. Optional: `OTEL_EXPORTER_OTLP_HEADERS` (`name=value,name2=value2`, for a vendor API key) and `OTEL_SERVICE_NAME` (default `laylaflow`).

Every workflow step attempt (`step <node type>`, which covers integration steps) and every office desk step (`office <node type>`) becomes a span. Spans continue the request trace when there is one, and start a new trace in the worker, so a step's trace id matches the `traceId` in its log lines.

Only these attributes are sent: node type, node id, execution id, organization id, error code. Step inputs, outputs, credentials and error messages are never exported.

Delivery is best effort and never affects a run. Batches go out every 5 seconds or at 256 spans, the queue holds 2048 spans (oldest dropped when full). Watch `laylaflow_otlp_spans_total{result="sent"|"dropped"}`; a rising `dropped` means the collector is unreachable or rejecting.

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
  - alert: LaylaFlowIntegrationOutage
    expr: |
      laylaflow_integration_steps_last_hour{outcome="error"}
        / clamp_min(sum by (integration) (laylaflow_integration_steps_last_hour), 1) > 0.5
      and on (integration) sum by (integration) (laylaflow_integration_steps_last_hour) >= 10
    for: 10m
    labels: { severity: page }
    annotations: { summary: "More than half of the recent steps for {{ $labels.integration }} are failing; check the provider status and stored credentials" }
  - alert: LaylaFlowCredentialRefreshFailing
    expr: laylaflow_credentials_current{state="refresh_failing"} > 0
    for: 30m
    labels: { severity: ticket }
    annotations: { summary: "Connections cannot refresh their tokens; owners must reconnect them" }
  - alert: LaylaFlowAiFailureRate
    expr: |
      laylaflow_ai_requests_last_hour{outcome="failed"}
        / clamp_min(sum(laylaflow_ai_requests_last_hour), 1) > 0.25
      and sum(laylaflow_ai_requests_last_hour) >= 10
    for: 15m
    labels: { severity: page }
    annotations: { summary: "More than 25% of AI calls in the past hour failed; check the provider and keys" }
  - alert: LaylaFlowAiConsumptionSpike
    expr: |
      laylaflow_ai_tokens_last_hour > 3 * avg_over_time(laylaflow_ai_tokens_last_hour[24h]) and laylaflow_ai_tokens_last_hour > 100000
    for: 15m
    labels: { severity: ticket }
    annotations: { summary: "AI token use is more than 3 times the 24 hour average; look for a runaway agent or loop" }
  - alert: LaylaFlowAiOutcomeUnknown
    expr: laylaflow_ai_outcome_unknown > 0
    for: 60m
    labels: { severity: ticket }
    annotations: { summary: "AI calls with an unknown provider outcome are waiting for review; costs may be wrong" }
  - alert: LaylaFlowWorkerUnavailable
    expr: absent(up{job="laylaflow-worker"} == 1)
    for: 3m
    labels: { severity: page }
    annotations: { summary: "No worker is answering scrapes. Queued runs will not start until one is back" }
  - alert: LaylaFlowWebDown
    expr: absent(up{job="laylaflow-web"} == 1)
    for: 2m
    labels: { severity: page }
    annotations: { summary: "No web replica is answering scrapes" }
  - alert: LaylaFlowMetricsSeriesDropped
    expr: increase(laylaflow_metrics_dropped_series_total[1h]) > 0
    labels: { severity: ticket }
    annotations: { summary: "A metric label has unbounded values; find and remove it" }
```

Notes on the rules: name your scrape jobs `laylaflow-web` and `laylaflow-worker` so the two availability rules match. Redis and database outages do not need their own rule, because both stop the database-sourced gauges or the queue from moving: a database outage turns `LaylaFlowMetricsStale` on, and a Redis outage shows up as `LaylaFlowQueueBacklog`. Use `GET /api/v1/health` for a direct dependency check from an uptime monitor.

## Suggested SLOs

- API availability: 99.9% of requests non-5xx over 30 days.
- API latency: 95% of requests under 500ms (`laylaflow_http_request_duration_ms` buckets).
- Queue latency: oldest pending execution under 60s for 99% of the time.

## Runbook

- **Backlog or stale gauges**: check the worker deployment and logs first, then database reachability. Stale-running rows are recovered by the worker's recovery sweep once it is healthy.
- **Dead letters rising**: auto-replay only retries rows that never started (bounded, with backoff). Rows left after the limit need a person: open the execution, fix the cause, replay it.
- **Office paused by breaker**: the Office page shows the reason. Fix the cause (revoked key, broken integration, bad prompt), then resume. Runs that finished before the resume are ignored.
- **Following one request**: take `x-request-id` from the response and search logs for `traceId`.
