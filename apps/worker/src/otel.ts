// Loaded with `node --import` before the app so instrumentations can hook modules as they load.
// Telemetry is only started when OTEL_EXPORTER_OTLP_ENDPOINT is set.
import { baseEnvSchema, loadEnv } from '@finops/config';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { startNodeSdk } from '@opentelemetry/sdk-node';
import { register as registerImportHooks } from 'import-in-the-middle/register-hooks.mjs';

let shutdown: () => Promise<void> = () => Promise.resolve();

const env = loadEnv(baseEnvSchema);
if (env.OTEL_EXPORTER_OTLP_ENDPOINT) {
  // ESM modules are only patchable through a loader hook. This uses the synchronous in-thread
  // module.registerHooks() path, which needs Node >= 24.11.1 (see engines in package.json).
  registerImportHooks();

  const sdk = startNodeSdk({
    logLevel: process.env.OTEL_LOG_LEVEL ?? 'warn',
    resourceAttributes: { 'service.name': env.OTEL_SERVICE_NAME ?? 'finops-worker' },
    instrumentations: [
      getNodeAutoInstrumentations({ '@opentelemetry/instrumentation-fs': { enabled: false } }),
    ],
  });
  shutdown = sdk.shutdown;
}

/** Flushes buffered telemetry. Safe to call when telemetry is disabled. */
export function shutdownTelemetry(): Promise<void> {
  return shutdown();
}
