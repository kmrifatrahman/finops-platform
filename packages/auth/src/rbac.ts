import { type Role } from '@finops/contracts';

export const PERMISSIONS = [
  'tenant:read',
  'tenant:manage',
  'members:read',
  'members:manage',
  'audit:read',
  'connections:read',
  'connections:manage',
  'costs:read',
  'recommendations:read',
  'recommendations:manage',
  'budgets:manage',
  'billing:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEWER: Permission[] = [
  'tenant:read',
  'members:read',
  'connections:read',
  'costs:read',
  'recommendations:read',
];
const ENGINEER: Permission[] = [...VIEWER, 'recommendations:manage'];
const FINOPS_ANALYST: Permission[] = [...ENGINEER, 'budgets:manage'];
const ADMIN: Permission[] = [
  ...FINOPS_ANALYST,
  'tenant:manage',
  'members:manage',
  'audit:read',
  'connections:manage',
];
const OWNER: Permission[] = [...ADMIN, 'billing:manage'];

/** The single source of truth for what each role may do. Anything not listed is denied. */
export const ROLE_PERMISSIONS: Readonly<Record<Role, ReadonlySet<Permission>>> = {
  owner: new Set(OWNER),
  admin: new Set(ADMIN),
  finops_analyst: new Set(FINOPS_ANALYST),
  engineer: new Set(ENGINEER),
  viewer: new Set(VIEWER),
};

/** Deny by default: unknown roles and unlisted permissions are refused. */
export function can(role: Role | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role].has(permission);
}
