import { type AccessTokenVerifier } from '@finops/auth';
import { type Me } from '@finops/contracts';
import { type Db, memberships, resolveOidcUser, tenants, users, withContext } from '@finops/db';
import { Inject, Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { type Principal } from '../../common/index.js';
import { ACCESS_TOKEN_VERIFIER, DB } from '../../infra/tokens.js';

const USER_CACHE_TTL_MS = 5 * 60_000;
const USER_CACHE_MAX = 10_000;

@Injectable()
export class IdentityService {
  /** issuer|subject → user id, so a valid token costs one DB round trip per 5 minutes, not per request. */
  private readonly userIds = new Map<string, { userId: string; expires: number }>();

  constructor(
    @Inject(ACCESS_TOKEN_VERIFIER) private readonly verify: AccessTokenVerifier,
    @Inject(DB) private readonly db: Db,
  ) {}

  /** Verifies the bearer token and maps it to our user (created on first sight). Throws if invalid. */
  async authenticate(token: string): Promise<Principal> {
    const claims = await this.verify(token);
    const key = `${claims.issuer}|${claims.subject}`;
    const now = Date.now();
    let cached = this.userIds.get(key);
    if (!cached || cached.expires < now) {
      const userId = await resolveOidcUser(this.db, {
        issuer: claims.issuer,
        subject: claims.subject,
        email: claims.email,
        displayName: claims.displayName,
      });
      if (this.userIds.size >= USER_CACHE_MAX) this.userIds.clear();
      cached = { userId, expires: now + USER_CACHE_TTL_MS };
      this.userIds.set(key, cached);
    }
    return {
      userId: cached.userId,
      issuer: claims.issuer,
      subject: claims.subject,
      email: claims.email,
      displayName: claims.displayName,
    };
  }

  /** The caller and every tenant they belong to (for the tenant switcher). */
  me(principal: Principal): Promise<Me> {
    return withContext(this.db, { userId: principal.userId }, async (tx) => {
      const [user] = await tx
        .select({ id: users.id, email: users.email, displayName: users.displayName })
        .from(users)
        .where(eq(users.id, principal.userId));
      const rows = await tx
        .select({
          tenantId: tenants.id,
          tenantName: tenants.name,
          tenantSlug: tenants.slug,
          role: memberships.role,
        })
        .from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(eq(memberships.userId, principal.userId))
        .orderBy(asc(tenants.name));
      return {
        user: user ?? {
          id: principal.userId,
          email: principal.email,
          displayName: principal.displayName,
        },
        memberships: rows,
      };
    });
  }
}
