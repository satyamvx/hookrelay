import type { PrismaClient } from '@hookrelay/db';
import type Redis from 'ioredis';

export interface DependencyCheck {
  ok: boolean;
  error?: string;
}

export interface ReadinessReport {
  ready: boolean;
  checks: {
    postgres: DependencyCheck;
    redis: DependencyCheck;
  };
}

export interface ReadinessDeps {
  prisma: PrismaClient;
  redis: Redis;
}

/**
 * Readiness is both a dependency check and a shutdown flag: during a graceful
 * shutdown the process marks itself not ready so the load balancer stops
 * routing new traffic before the socket is closed.
 */
export class ReadinessState {
  private acceptingTraffic = false;

  constructor(private readonly deps: ReadinessDeps) {}

  markReady(): void {
    this.acceptingTraffic = true;
  }

  markNotReady(): void {
    this.acceptingTraffic = false;
  }

  get isReady(): boolean {
    return this.acceptingTraffic;
  }

  async check(): Promise<ReadinessReport> {
    const [postgres, redis] = await Promise.all([this.checkPostgres(), this.checkRedis()]);
    return {
      ready: this.acceptingTraffic && postgres.ok && redis.ok,
      checks: { postgres, redis },
    };
  }

  private async checkPostgres(): Promise<DependencyCheck> {
    try {
      await this.deps.prisma.$queryRawUnsafe('SELECT 1');
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'unknown error' };
    }
  }

  private async checkRedis(): Promise<DependencyCheck> {
    try {
      const reply = await this.deps.redis.ping();
      return { ok: reply === 'PONG' };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'unknown error' };
    }
  }
}
