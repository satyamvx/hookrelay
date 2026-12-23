import { Gauge, Registry, collectDefaultMetrics } from 'prom-client';

export interface WorkerMetrics {
  registry: Registry;
  dependencyHealthy: Gauge<'dependency'>;
  heartbeatFailures: Gauge<'dependency'>;
}

export function createWorkerMetrics(service: string): WorkerMetrics {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry, prefix: 'hookrelay_' });

  const dependencyHealthy = new Gauge({
    name: 'hookrelay_dependency_healthy',
    help: '1 when the dependency answered its last health check, 0 otherwise',
    labelNames: ['dependency'],
    registers: [registry],
  });

  const heartbeatFailures = new Gauge({
    name: 'hookrelay_dependency_health_failures_total',
    help: 'Consecutive failed health checks per dependency',
    labelNames: ['dependency'],
    registers: [registry],
  });

  return { registry, dependencyHealthy, heartbeatFailures };
}
