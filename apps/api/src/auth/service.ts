import type { PrismaClient } from '@hookrelay/db';
import {
  AppError,
  apiKeyMatches,
  isPermission,
  parseApiKey,
  permissionsFor,
  signAccessToken,
  verifyAccessToken,
  type Permission,
  type Role,
} from '@hookrelay/core';

export interface UserPrincipal {
  kind: 'user';
  tenantId: string;
  userId: string;
  role: Role;
  scopes: Permission[];
}

export interface ApiKeyPrincipal {
  kind: 'apiKey';
  tenantId: string;
  apiKeyId: string;
  scopes: Permission[];
}

export type Principal = UserPrincipal | ApiKeyPrincipal;

export interface AuthServiceOptions {
  prisma: PrismaClient;
  jwtSecret: string;
  jwtExpiresIn: string;
  apiKeyPepper: string;
}

/** How often lastUsedAt is refreshed for an API key. */
const LAST_USED_REFRESH_MS = 60_000;

export class AuthService {
  constructor(private readonly options: AuthServiceOptions) {}

  issueAccessToken(user: { id: string; tenantId: string; role: string }): string {
    return signAccessToken({
      userId: user.id,
      tenantId: user.tenantId,
      role: user.role as Role,
      secret: this.options.jwtSecret,
      expiresIn: this.options.jwtExpiresIn,
    });
  }

  async authenticateUserToken(token: string): Promise<UserPrincipal> {
    const claims = verifyAccessToken(token, this.options.jwtSecret);
    const user = await this.options.prisma.user.findUnique({
      where: { id: claims.sub },
      include: { tenant: true },
    });
    if (!user) throw AppError.unauthorized('Account no longer exists');
    if (user.tenantId !== claims.tid) throw AppError.unauthorized('Invalid access token');
    if (user.tenant.status !== 'active') throw AppError.forbidden('Tenant is suspended');
    // The role always comes from the database, never from the token: a demoted
    // admin must lose admin powers immediately, not when the token expires.
    return this.toUserPrincipal(user.tenantId, user.id, user.role as Role);
  }

  async authenticateApiKey(value: string): Promise<ApiKeyPrincipal> {
    const parsed = parseApiKey(value);
    if (!parsed) throw AppError.unauthorized('Invalid API key');

    const record = await this.options.prisma.apiKey.findUnique({
      where: { prefix: parsed.prefix },
      include: { tenant: true },
    });
    if (!record) throw AppError.unauthorized('Invalid API key');
    if (record.revokedAt) throw AppError.unauthorized('API key has been revoked');
    if (record.expiresAt && record.expiresAt.getTime() <= Date.now()) {
      throw AppError.unauthorized('API key has expired');
    }
    if (!apiKeyMatches(this.options.apiKeyPepper, parsed.secret, record.keyHash)) {
      throw AppError.unauthorized('Invalid API key');
    }
    if (record.tenant.status !== 'active') throw AppError.forbidden('Tenant is suspended');

    void this.touchApiKey(record.id, record.lastUsedAt);

    return {
      kind: 'apiKey',
      tenantId: record.tenantId,
      apiKeyId: record.id,
      scopes: record.scopes.filter((scope): scope is Permission => isPermission(scope)),
    };
  }

  private toUserPrincipal(tenantId: string, userId: string, role: Role): UserPrincipal {
    return { kind: 'user', tenantId, userId, role, scopes: permissionsFor(role) };
  }

  /**
   * lastUsedAt is refreshed at most once a minute and never awaited: it is
   * telemetry, not business data, and a write per request would halve the
   * ingest throughput for no benefit.
   */
  private async touchApiKey(apiKeyId: string, lastUsedAt: Date | null): Promise<void> {
    const now = Date.now();
    if (lastUsedAt && now - lastUsedAt.getTime() < LAST_USED_REFRESH_MS) return;
    try {
      await this.options.prisma.apiKey.update({
        where: { id: apiKeyId },
        data: { lastUsedAt: new Date(now) },
      });
    } catch {
      // Telemetry must never fail a request.
    }
  }
}
