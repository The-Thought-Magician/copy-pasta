import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: ['packages/*', 'apps/*'],
    maxWorkers: 3,
    coverage: {
      provider: 'v8',
      include: [
        'packages/*/src/**/*.{ts,tsx}',
        'apps/*/src/**/*.{ts,tsx}',
        'apps/web/entry/**/*.ts',
      ],
      // main.ts and main.tsx only wire real sockets, processes and the DOM root; the end-to-end run covers them.
      exclude: ['**/*.test.{ts,tsx}', '**/main.{ts,tsx}'],
      thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
    },
  },
})
