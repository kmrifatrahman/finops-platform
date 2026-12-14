import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC compiles the NestJS decorators with emitDecoratorMetadata, which Vite's own transform does not.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: { include: ['src/**/*.test.ts'] },
});
