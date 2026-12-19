// Runs only test/fixtures/leak.fixture.ts, which test/copilot-fake-cleanup.test.ts starts as a separate vitest run.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  root: join(dirname(fileURLToPath(import.meta.url)), '..', '..'),
  test: { include: ['test/fixtures/leak.fixture.ts'] },
})
