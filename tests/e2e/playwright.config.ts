import { defineConfig, devices } from '@playwright/test';

const baseURL = ( process.env.E2E_BASE_URL || '' ).replace( /\/$/, '' ) + '/';

export default defineConfig( {
	testDir: '.',
	outputDir: 'test-results',
	reporter: [ [ 'list' ], [ 'html', { open: 'never', outputFolder: 'playwright-report' } ] ],
	// Every test opens one browser context per user; run them one after another
	workers: 1,
	timeout: 180000,
	expect: { timeout: 30000 },
	use: {
		baseURL,
		ignoreHTTPSErrors: true, // local stacks use self-signed certificates
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure',
	},
	projects: [
		{ name: 'setup', testMatch: /auth\.setup\.ts/ },
		{
			name: 'chromium',
			use: { ...devices[ 'Desktop Chrome' ] },
			dependencies: [ 'setup' ],
		},
	],
} );
