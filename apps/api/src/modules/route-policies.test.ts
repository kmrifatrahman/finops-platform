import 'reflect-metadata';
import { RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { AUDIT_KEY, PERMISSION_KEY, PUBLIC_KEY, USER_SCOPED_KEY } from '../common/index.js';
import { AuditController } from './audit/audit.controller.js';
import { ConnectionsController } from './connections/connections.controller.js';
import { CostsController } from './costs/costs.controller.js';
import { HealthController } from './health/health.controller.js';
import { IngestionController } from './ingestion/ingestion.controller.js';
import { MeController } from './identity/me.controller.js';
import { RecommendationsController } from './recommendations/recommendations.controller.js';
import { TenantsController } from './tenancy/tenants.controller.js';

// Add every controller here. The test fails if a route is missing a policy or an audit marker.
const CONTROLLERS: Type[] = [
  HealthController,
  MeController,
  TenantsController,
  AuditController,
  ConnectionsController,
  IngestionController,
  CostsController,
  RecommendationsController,
];

const routes = CONTROLLERS.flatMap((controller) =>
  Object.getOwnPropertyNames(controller.prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => {
      const handler = (controller.prototype as Record<string, unknown>)[name] as object;
      const meta = (key: string): unknown =>
        Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, controller);
      return {
        id: `${controller.name}.${name}`,
        isRoute: Reflect.getMetadata(PATH_METADATA, handler) !== undefined,
        method: Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod,
        policies: [PUBLIC_KEY, USER_SCOPED_KEY, PERMISSION_KEY].filter(
          (k) => meta(k) !== undefined,
        ),
        audited: meta(AUDIT_KEY) !== undefined,
      };
    })
    .filter((r) => r.isRoute),
);

describe('route policies', () => {
  it('finds the routes', () => {
    expect(routes.length).toBeGreaterThanOrEqual(6);
  });

  it.each(routes)('$id declares exactly one access policy', (route) => {
    expect(route.policies).toHaveLength(1);
  });

  it.each(routes.filter((r) => r.method !== RequestMethod.GET))(
    '$id (write) is audited',
    (route) => {
      expect(route.audited).toBe(true);
    },
  );
});
