export const ROLES = ['owner', 'admin', 'member'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'members:read',
  'members:write',
  'members:role',
  'apikeys:read',
  'apikeys:write',
  'endpoints:read',
  'endpoints:write',
  'events:read',
  'events:write',
  'deliveries:read',
  'deliveries:replay',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (PERMISSIONS as readonly string[]).includes(value);
}

/**
 * Owner: everything, including role management.
 * Admin: everything except changing roles, which is reserved for the owner.
 * Member: read only. Members cannot create API keys, so a compromised member
 * account cannot mint machine credentials.
 */
const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: PERMISSIONS.filter((permission) => permission !== 'members:role'),
  member: ['members:read', 'apikeys:read', 'endpoints:read', 'events:read', 'deliveries:read'],
};

export function permissionsFor(role: Role): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/**
 * Scopes an API key may hold. Machine credentials never get member
 * management: an API key manages events, not people.
 */
export const API_KEY_SCOPES = [
  'apikeys:read',
  'apikeys:write',
  'endpoints:read',
  'endpoints:write',
  'events:read',
  'events:write',
  'deliveries:read',
  'deliveries:replay',
] as const satisfies readonly Permission[];

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];
