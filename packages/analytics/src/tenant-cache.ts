import { createHash } from 'node:crypto';
import { type Redis } from 'ioredis';
import { z } from 'zod';

const tenantIdSchema = z.uuid();

/**
 * Redis cache for tenant data (e.g. dashboard queries). Every key is under `t:{tenantId}:`, the
 * tenant id is validated, and invalidation bumps a per-tenant version so one INCR drops all of a
 * tenant's entries without touching other tenants (old keys expire through their TTL).
 */
export class TenantCache {
  constructor(
    private readonly redis: Redis,
    private readonly defaultTtlSeconds = 15 * 60,
  ) {}

  private prefix(tenantId: string): string {
    return `t:${tenantIdSchema.parse(tenantId)}:`;
  }

  private async key(tenantId: string, namespace: string, query: unknown): Promise<string> {
    const prefix = this.prefix(tenantId);
    const version = (await this.redis.get(`${prefix}cache-version`)) ?? '0';
    const hash = createHash('sha256').update(JSON.stringify(query)).digest('base64url');
    return `${prefix}cache:v${version}:${namespace}:${hash}`;
  }

  async get<T>(tenantId: string, namespace: string, query: unknown): Promise<T | null> {
    const raw = await this.redis.get(await this.key(tenantId, namespace, query));
    return raw === null ? null : (JSON.parse(raw) as T);
  }

  async set(
    tenantId: string,
    namespace: string,
    query: unknown,
    value: unknown,
    ttlSeconds = this.defaultTtlSeconds,
  ): Promise<void> {
    await this.redis.set(
      await this.key(tenantId, namespace, query),
      JSON.stringify(value),
      'EX',
      ttlSeconds,
    );
  }

  /**
   * Returns the cached value or computes, stores and returns it. The key is taken before computing,
   * so a result that was overtaken by an invalidation is never stored as current. Without Redis it
   * just computes; `onError` gets the reason.
   */
  async wrap<T>(
    tenantId: string,
    namespace: string,
    query: unknown,
    compute: () => Promise<T>,
    onError: (error: unknown) => void = () => undefined,
  ): Promise<T> {
    this.prefix(tenantId); // an invalid tenant id is a bug, not a cache failure
    let key: string | undefined;
    try {
      key = await this.key(tenantId, namespace, query);
      const raw = await this.redis.get(key);
      if (raw !== null) return JSON.parse(raw) as T;
    } catch (error) {
      onError(error);
      key = undefined;
    }
    const value = await compute();
    if (key) {
      await this.redis.set(key, JSON.stringify(value), 'EX', this.defaultTtlSeconds).catch(onError);
    }
    return value;
  }

  /** Drops every cached entry of one tenant (e.g. after an ingestion run). */
  async invalidateTenant(tenantId: string): Promise<void> {
    await this.redis.incr(`${this.prefix(tenantId)}cache-version`);
  }
}
