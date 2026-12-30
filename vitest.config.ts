import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => {
  const migrations = await readD1Migrations(fileURLToPath(new URL('./migrations', import.meta.url)))

  return {
    test: {
      projects: [
        {
          // Runs inside workerd with its own throwaway D1; the dev database is never touched.
          plugins: [
            cloudflareTest({
              remoteBindings: false,
              // The test run config, so that the owner's secret file is never loaded.
              wrangler: { configPath: './test-run/wrangler.jsonc' },
              miniflare: { bindings: { TEST_MIGRATIONS: migrations, APP_SECRET: 'fake-unit-test-value-0123456789abcdef' } },
            }),
          ],
          test: {
            name: 'worker',
            include: ['test/worker/**/*.test.ts'],
            // The lockout tests hash dozens of passwords each, close to the 5 s default on a busy machine.
            testTimeout: 30_000,
          },
        },
        {
          test: {
            name: 'node',
            environment: 'node',
            include: ['test/node/**/*.test.ts'],
            testTimeout: 120_000,
            hookTimeout: 120_000,
          },
        },
      ],
    },
  }
})
