import 'reflect-metadata';
import { apiEnvSchema, loadEnv } from '@finops/config';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { configureApp } from './configure-app.js';
import { shutdownTelemetry } from './otel.js';

const env = loadEnv(apiEnvSchema);

const app = await NestFactory.create<NestFastifyApplication>(
  AppModule.register(env),
  new FastifyAdapter({ bodyLimit: 1_048_576 }),
  { bufferLogs: true },
);
const logger = app.get(Logger);
app.useLogger(logger);
await configureApp(app, env);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.log(`Received ${signal}, shutting down`);
    void app
      .close()
      .then(shutdownTelemetry)
      .finally(() => process.exit(0));
  });
}

await app.listen(env.API_PORT, env.API_HOST);
logger.log(`API listening on http://${env.API_HOST}:${env.API_PORT}`);
