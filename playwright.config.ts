import { defineConfig, devices } from '@playwright/test'
import { E2E_URL } from './e2e/adresse'

/**
 * Browser tests on the production build (`pnpm build` first), in front of a fake PocketBase.
 * Files are `*.spec.ts`: vitest only reads `*.test.ts`.
 */
export default defineConfig({
	testDir: 'e2e',
	timeout: 60_000,
	expect: { timeout: 10_000 },
	workers: 2,
	forbidOnly: Boolean(process.env.CI),
	// One retry in CI only: a test that passes the second time is reported as flaky
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
	use: { baseURL: E2E_URL, trace: 'retain-on-failure' },
	projects: [
		{ name: 'bureau', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 720 } } },
		{ name: 'mobile', use: { ...devices['Pixel 7'] } },
	],
	webServer: {
		command: 'pnpm exec tsx e2e/serveur.ts',
		url: `${E2E_URL}/api/health`,
		reuseExistingServer: false,
		timeout: 90_000,
		gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
	},
})
