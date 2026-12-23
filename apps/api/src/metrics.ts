import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import type { RequestHandler } from 'express';

export interface MetricsBundle {
  registry: Registry;
  httpRequests: Counter<'method' | 'route' | 'status_code'>;
  httpDuration: Histogram<'method' | 'route'>;
  httpMiddleware: RequestHandler;
}

/**
 * One registry per process. The route label is resolved after the response so
 * that /events/:id does not explode into one time series per event id.
 */
export function createMetrics(service: string): MetricsBundle {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry, prefix: 'hookrelay_' });

  const httpRequests = new Counter({
    name: 'hookrelay_http_requests_total',
    help: 'Total HTTP requests handled, labelled by route and status code',
    labelNames: ['method', 'route', 'status_code'],
    registers: [registry],
  });

  const httpDuration = new Histogram({
    name: 'hookrelay_http_request_duration_seconds',
    help: 'HTTP request latency in seconds',
    labelNames: ['method', 'route'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });

  const httpMiddleware: RequestHandler = (req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      // Express types the route as any, so narrow it before building the label.
      const routePath = (req.route as { path?: string } | undefined)?.path;
      const route = routePath ? req.baseUrl + routePath : 'unmatched';
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      httpRequests.inc({ method: req.method, route, status_code: String(res.statusCode) });
      httpDuration.observe({ method: req.method, route }, seconds);
    });
    next();
  };

  return { registry, httpRequests, httpDuration, httpMiddleware };
}
