import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
      '@domain': path.resolve(import.meta.dirname, './src/domain'),
      '@application': path.resolve(import.meta.dirname, './src/application'),
      '@shared': path.resolve(import.meta.dirname, './src/shared'),
      '@electron': path.resolve(import.meta.dirname, './electron'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'tests/unit/workflow-three-way-merge.test.ts',
      'tests/integration/cloud-draft-baseline.test.ts',
      'tests/integration/project-merge-sync.test.ts',
    ],
  },
});
