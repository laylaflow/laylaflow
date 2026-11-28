# LaylaFlow Load Tests

k6 load test scripts for the LaylaFlow API. These prove the platform
handles real traffic before you deploy to production.

## Prerequisites

Install [k6](https://k6.io):

```bash
# macOS
brew install k6

# Linux
sudo gpg -k
sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3915A23335CCA398FBA3F0AD10F5B
echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" | sudo tee /etc/apt/sources.list.d/k6.list
sudo apt update
sudo apt install k6
```

## Running the tests

### 1. API throughput baseline

Tests health, workflow list, billing usage, and feature flags endpoints
under ramping load (20 → 50 concurrent VUs over 3.5 minutes).

```bash
k6 run tests/load/api-throughput.js \
  -e BASE_URL=http://localhost:3000 \
  -e AUTH_TOKEN=your_api_token
```

### 2. Webhook ingress throughput

Tests the public webhook endpoint's ability to handle concurrent
incoming webhooks (10 → 30 VUs over 5 minutes).

```bash
k6 run tests/load/webhook-ingress.js \
  -e BASE_URL=http://localhost:3000 \
  -e WEBHOOK_ID=wh_xxx \
  -e WEBHOOK_SECRET=your_webhook_secret
```

### 3. Paystack webhook handler

Tests the Paystack billing webhook under concurrent subscription events
(5 → 20 VUs over 4 minutes). Requires the Paystack secret key so the
test can generate valid HMAC-SHA512 signatures.

```bash
k6 run tests/load/paystack-webhook.js \
  -e BASE_URL=http://localhost:3000 \
  -e PAYSTACK_SECRET_KEY=sk_test_xxx \
  -e PAYSTACK_PRO_PLAN_CODE=PLN_xxx
```

## Thresholds

All tests enforce thresholds — k6 exits non-zero if any threshold is
breached:

| Metric | Threshold |
|---|---|
| `http_req_duration` p(95) | < 500ms (API), < 2000ms (webhooks) |
| `http_req_duration` p(99) | < 1000ms (API), < 5000ms (webhooks) |
| Error rate | < 5% (API), < 10% (webhooks), < 5% (Paystack) |

## CI integration

Add to `.github/workflows/load-test.yml`:

```yaml
name: Load test
on: [deployment_status]
jobs:
  k6:
    if: github.event.deployment_status.state == 'success'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: grafana/k6-action@v0.3.1
        with:
          filename: tests/load/api-throughput.js
        env:
          BASE_URL: ${{ github.event.deployment_status.target_url }}
          AUTH_TOKEN: ${{ secrets.LOAD_TEST_TOKEN }}
```
