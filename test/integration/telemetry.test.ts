import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  MeterProvider,
  MetricReader,
  type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventsOf, startStack, type TestStack } from '../helpers.ts';

class TestReader extends MetricReader {
  constructor() {
    super({ aggregationTemporalitySelector: () => AggregationTemporality.CUMULATIVE });
  }
  protected async onForceFlush() {}
  protected async onShutdown() {}
}

const reader = new TestReader();
let stack: TestStack;

beforeAll(async () => {
  metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
  stack = await startStack({ GUARDRAIL_MODEL: 'anthropic/claude-haiku-5-5' });
});

afterAll(async () => {
  await stack.close();
  metrics.disable();
});

interface HistogramPoint {
  attributes: Record<string, unknown>;
  value: { sum: number; count: number };
}

function points(collected: ResourceMetrics, name: string): HistogramPoint[] {
  return collected.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === name)
    .flatMap((metric) => metric.dataPoints as unknown as HistogramPoint[]);
}

describe('telemetry', () => {
  it('records runs and tokens as OTLP metrics', async () => {
    const user = stack.signUp();
    const thread = await user.createThread();
    const events = await user.say(thread.id, 'Hi');
    expect(eventsOf(events, 'done')[0].status).toBe('completed');

    const { resourceMetrics } = await reader.collect();
    const runs = points(resourceMetrics, 'agent.run.duration');
    expect(
      runs.find((point) => point.attributes['agent.run.status'] === 'completed')?.value.count,
    ).toBeGreaterThan(0);
    const tokens = points(resourceMetrics, 'gen_ai.client.token.usage');
    for (const model of ['claude-sonnet-5-5', 'claude-haiku-5-5']) {
      const input = tokens.find(
        ({ attributes }) =>
          attributes['gen_ai.token.type'] === 'input' &&
          attributes['gen_ai.request.model'] === model,
      );
      expect(input?.value.sum, model).toBeGreaterThanOrEqual(100);
    }
  });
});
