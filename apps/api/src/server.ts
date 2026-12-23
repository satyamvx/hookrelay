import express, { type Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import type { Logger } from 'pino';
import type { PrismaClient } from '@hookrelay/db';
import type Redis from 'ioredis';
import { createMetrics } from './metrics';
import { ReadinessState } from './readiness';
import { requestContext } from './middleware/request-context';
import { errorHandler, notFoundHandler } from './middleware/error-handler';
import { healthRoutes } from './routes/health';
import { createV1Router } from './routes';
import { AuthService } from './auth/service';

export interface AppDeps {
  prisma: PrismaClient;
  redis: Redis;
  logger: Logger;
  serviceName: string;
  corsOrigins?: string[];
  jwtSecret: string;
  jwtExpiresIn?: string;
  apiKeyPepper: string;
}

export interface BuiltApp {
  app: Express;
  readiness: ReadinessState;
  auth: AuthService;
}

export function createApp(deps: AppDeps): BuiltApp {
  const metrics = createMetrics(deps.serviceName);
  const readiness = new ReadinessState({ prisma: deps.prisma, redis: deps.redis });
  const auth = new AuthService({
    prisma: deps.prisma,
    jwtSecret: deps.jwtSecret,
    jwtExpiresIn: deps.jwtExpiresIn ?? '15m',
    apiKeyPepper: deps.apiKeyPepper,
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use(helmet());
  app.use(
    cors({
      origin: deps.corsOrigins && deps.corsOrigins.length > 0 ? deps.corsOrigins : false,
      allowedHeaders: [
        'content-type',
        'authorization',
        'idempotency-key',
        'x-request-id',
        'x-api-key',
      ],
      exposedHeaders: ['x-request-id', 'x-ratelimit-limit', 'x-ratelimit-remaining'],
    }),
  );

  app.use(requestContext(deps.logger));
  app.use(express.json({ limit: '256kb' }));
  app.use(metrics.httpMiddleware);

  app.get('/metrics', async (_req, res) => {
    res.setHeader('Content-Type', metrics.registry.contentType);
    res.end(await metrics.registry.metrics());
  });

  app.use(healthRoutes({ readiness, serviceName: deps.serviceName }));

  app.use('/v1', createV1Router({ prisma: deps.prisma, auth, apiKeyPepper: deps.apiKeyPepper }));

  app.use(notFoundHandler());
  app.use(errorHandler(deps.logger));

  return { app, readiness, auth };
}
