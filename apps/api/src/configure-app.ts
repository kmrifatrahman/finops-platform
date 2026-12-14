import helmet from '@fastify/helmet';
import { type ApiEnv } from '@finops/config';
import { TENANT_HEADER } from '@finops/contracts';
import { type NestFastifyApplication } from '@nestjs/platform-fastify';

/** HTTP hardening shared by the real server and the tests. */
export async function configureApp(
  app: NestFastifyApplication,
  env: Pick<ApiEnv, 'WEB_URL'>,
): Promise<void> {
  // The API serves JSON only, so the CSP can deny everything.
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"] },
    },
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  app.enableCors({
    origin: env.WEB_URL,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['authorization', 'content-type', TENANT_HEADER],
  });
}
