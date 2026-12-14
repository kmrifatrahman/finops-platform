import { type Role } from '@finops/contracts';
import { type FastifyRequest } from 'fastify';

/** The authenticated caller, set by the identity module's AuthGuard. */
export interface Principal {
  userId: string;
  issuer: string;
  subject: string;
  email: string | null;
  displayName: string | null;
}

/** The tenant a request acts in, set by the tenancy module's TenantAccessGuard. */
export interface TenantContext {
  tenantId: string;
  role: Role;
}

export type AppRequest = FastifyRequest & {
  principal?: Principal;
  tenant?: TenantContext;
};
