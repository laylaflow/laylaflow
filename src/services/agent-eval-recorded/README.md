Fixtures captured from real model runs live here, one JSON file per fixture, named <id>.json.
Capture one with: bun scripts/capture-quality-fixture.ts <spec.json> --model <model> --confirm
They are validated, replayed and held to the quality thresholds by src/__tests__/112-agent-eval-capture.test.ts.
