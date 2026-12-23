import { Router } from 'express';
import type { ReadinessState } from '../readiness';

export interface HealthDeps {
  readiness: ReadinessState;
  serviceName: string;
}

/**
 * Liveness and readiness live under /healthz and /readyz with no prefix so
 * that the metric route label stays readable.
 */
export function healthRoutes(deps: HealthDeps): Router {
  const router = Router();

  router.get('/healthz', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: deps.serviceName,
      uptimeSeconds: Math.round(process.uptime()),
      pid: process.pid,
    });
  });

  router.get('/readyz', async (_req, res) => {
    const report = await deps.readiness.check();
    res.status(report.ready ? 200 : 503).json({
      status: report.ready ? 'ready' : 'not_ready',
      service: deps.serviceName,
      checks: report.checks,
    });
  });

  return router;
}
