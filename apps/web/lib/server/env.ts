import { loadEnv, type WebEnv, webEnvSchema } from '@finops/config';

let cached: WebEnv | undefined;

/** Validated server-side settings. Never import this from a client component. */
export function webEnv(): WebEnv {
  cached ??= loadEnv(webEnvSchema);
  return cached;
}

/** True when the app is served over HTTPS (cookies get Secure and the __Host- prefix). */
export function isSecure(): boolean {
  return new URL(webEnv().WEB_URL).protocol === 'https:';
}
