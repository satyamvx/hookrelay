import {
  API_KEY_SCOPES,
  can,
  isPermission,
  isRole,
  PERMISSIONS,
} from '@hookrelay/core';

describe('roles and permissions', () => {
  it('gives the owner every permission', () => {
    for (const permission of PERMISSIONS) {
      expect(can('owner', permission)).toBe(true);
    }
  });

  it('reserves role management for the owner', () => {
    expect(can('owner', 'members:role')).toBe(true);
    expect(can('admin', 'members:role')).toBe(false);
    expect(can('member', 'members:role')).toBe(false);
  });

  it('keeps members read only', () => {
    expect(can('member', 'members:read')).toBe(true);
    expect(can('member', 'events:read')).toBe(true);
    expect(can('member', 'events:write')).toBe(false);
    expect(can('member', 'apikeys:write')).toBe(false);
    expect(can('member', 'deliveries:replay')).toBe(false);
  });

  it('never grants member management through an api key scope', () => {
    for (const scope of API_KEY_SCOPES) {
      expect(scope.startsWith('members:')).toBe(false);
    }
  });

  it('validates role and permission strings', () => {
    expect(isRole('owner')).toBe(true);
    expect(isRole('superuser')).toBe(false);
    expect(isPermission('events:write')).toBe(true);
    expect(isPermission('events:delete')).toBe(false);
  });
});
