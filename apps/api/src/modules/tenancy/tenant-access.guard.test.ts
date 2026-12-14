import 'reflect-metadata';
import { type Role } from '@finops/contracts';
import { BadRequestException, type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { type AppRequest, Public, RequirePermission, UserScoped } from '../../common/index.js';
import { type AuditService } from '../audit/index.js';
import { TenantAccessGuard } from './tenant-access.guard.js';
import { type TenancyService } from './tenancy.service.js';

const TENANT = '11111111-1111-4111-8111-111111111111';

class Routes {
  @Public() health(): void {}
  @UserScoped() me(): void {}
  @RequirePermission('audit:read') auditLog(): void {}
  noPolicy(): void {}
}

function setup(role: Role | null) {
  const tenancy = { roleOf: vi.fn().mockResolvedValue(role) };
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const guard = new TenantAccessGuard(
    new Reflector(),
    tenancy as unknown as TenancyService,
    audit as unknown as AuditService,
  );
  const run = (handler: keyof Routes, headers: Record<string, string> = {}) => {
    const req = {
      headers,
      url: '/x',
      principal: { userId: 'u1', issuer: 'i', subject: 's', email: null, displayName: null },
    } as unknown as AppRequest;
    const context = {
      getHandler: () => Routes.prototype[handler],
      getClass: () => Routes,
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    return { req, result: guard.canActivate(context) };
  };
  return { run, tenancy, audit };
}

describe('TenantAccessGuard', () => {
  it('lets @Public and @UserScoped routes through without a tenant', async () => {
    const { run } = setup(null);
    await expect(run('health').result).resolves.toBe(true);
    await expect(run('me').result).resolves.toBe(true);
  });

  it('denies routes that declare no access policy', async () => {
    const { run } = setup('owner');
    await expect(run('noPolicy', { 'x-tenant-id': TENANT }).result).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('requires a valid tenant header', async () => {
    const { run, tenancy } = setup('owner');
    await expect(run('auditLog').result).rejects.toBeInstanceOf(BadRequestException);
    await expect(run('auditLog', { 'x-tenant-id': 'not-a-uuid' }).result).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tenancy.roleOf).not.toHaveBeenCalled();
  });

  it('denies non-members and records it outside the tenant', async () => {
    const { run, audit } = setup(null);
    await expect(run('auditLog', { 'x-tenant-id': TENANT }).result).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'access.denied', outcome: 'denied', tenantId: null }),
    );
  });

  it('denies members whose role lacks the permission, recorded in the tenant', async () => {
    const { run, audit } = setup('viewer');
    await expect(run('auditLog', { 'x-tenant-id': TENANT }).result).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT }));
  });

  it('admits members with the permission and sets the tenant context', async () => {
    const { run, audit } = setup('admin');
    const { req, result } = run('auditLog', { 'x-tenant-id': TENANT });
    await expect(result).resolves.toBe(true);
    expect(req.tenant).toEqual({ tenantId: TENANT, role: 'admin' });
    expect(audit.record).not.toHaveBeenCalled();
  });
});
