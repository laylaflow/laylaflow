import { describe, expect, it } from 'bun:test'
import { renderPrometheusMetrics } from '@/lib/metrics'
import { applyTriggerDeliveryMetrics } from '@/services/operational-metrics'

describe('workflow trigger delivery gauges', () => {
  it('reports pending, retrying and dead deliveries and ignores malformed fields', () => {
    applyTriggerDeliveryMetrics({ pending: 3, delivering: 1, retrying: '2', dead: 4, delivered_1h: 9, oldest_due_seconds: 120, events_undiscovered: 5, extra: 'x' })
    applyTriggerDeliveryMetrics({ pending: -1, dead: 'many' })
    const text = renderPrometheusMetrics()
    expect(text).toContain('laylaflow_workflow_trigger_deliveries_current{state="pending"} 3')
    expect(text).toContain('laylaflow_workflow_trigger_deliveries_current{state="retrying"} 2')
    expect(text).toContain('laylaflow_workflow_trigger_deliveries_current{state="dead"} 4')
    expect(text).toContain('laylaflow_oldest_due_workflow_trigger_delivery_seconds 120')
    expect(text).toContain('laylaflow_workflow_trigger_events_undiscovered 5')
  })
})
