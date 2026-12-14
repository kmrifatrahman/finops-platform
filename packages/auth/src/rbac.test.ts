import { type Role } from '@finops/contracts';
import { describe, expect, it } from 'vitest';
import { can, PERMISSIONS, ROLE_PERMISSIONS } from './rbac.js';

describe('RBAC', () => {
  it('denies everything without a role', () => {
    for (const permission of PERMISSIONS) {
      expect(can(null, permission)).toBe(false);
      expect(can(undefined, permission)).toBe(false);
    }
  });

  it('gives owners every permission', () => {
    for (const permission of PERMISSIONS) expect(can('owner', permission)).toBe(true);
  });

  it('keeps each role a superset of the one below it', () => {
    const ladder: Role[] = ['viewer', 'engineer', 'finops_analyst', 'admin', 'owner'];
    for (let i = 1; i < ladder.length; i++) {
      const lower = ROLE_PERMISSIONS[ladder[i - 1] as Role];
      const higher = ROLE_PERMISSIONS[ladder[i] as Role];
      for (const permission of lower) expect(higher.has(permission)).toBe(true);
    }
  });

  it.each([
    ['viewer', 'costs:read', true],
    ['viewer', 'recommendations:manage', false],
    ['viewer', 'audit:read', false],
    ['engineer', 'recommendations:manage', true],
    ['engineer', 'budgets:manage', false],
    ['finops_analyst', 'budgets:manage', true],
    ['finops_analyst', 'members:manage', false],
    ['admin', 'audit:read', true],
    ['admin', 'members:manage', true],
    ['admin', 'billing:manage', false],
  ] as const)('%s → %s = %s', (role, permission, expected) => {
    expect(can(role, permission)).toBe(expected);
  });
});
