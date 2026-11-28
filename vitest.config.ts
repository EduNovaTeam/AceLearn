import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

// Server and shared-lib tests. The Vue app runs its own vitest under frontend/.
export default defineConfig({
  resolve: { alias: { '@': resolve(import.meta.dirname, 'src') } },
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 15000 },
});
