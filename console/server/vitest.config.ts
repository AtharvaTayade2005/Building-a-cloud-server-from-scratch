import { defineConfig } from 'vitest/config';

export default defineConfig({
  // "development" makes the simulator import resolve to its TypeScript source, so tests need no build first.
  resolve: { conditions: ['development'] },
  ssr: { resolve: { conditions: ['development'] } },
  test: { include: ['test/**/*.test.ts'], testTimeout: 20000, hookTimeout: 20000 },
});
