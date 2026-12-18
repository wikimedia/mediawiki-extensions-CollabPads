import { test as setup, expect, type Page } from '@playwright/test';
import { getUsers, storageStateOf } from './users';

// Logs in every test user via the Action API and stores the sessions (plus cookie consent).
// API login avoids UI differences between skins/languages and keeps the password out of
// DOM snapshots in test reports.
async function logIn( page: Page, baseURL: string, user: string, password: string ): Promise<void> {
	const tokenRes = await page.request.get( 'api.php?action=query&meta=tokens&type=login&format=json' );
	const logintoken = ( await tokenRes.json() ).query.tokens.logintoken;
	const loginRes = await page.request.post( 'api.php', {
		form: {
			action: 'clientlogin',
			format: 'json',
			username: user,
			password,
			logintoken,
			loginreturnurl: new URL( 'index.php', baseURL ).href,
		},
	} );
	let result = ( await loginRes.json() ).clientlogin || {};

	// BlueSpicePrivacy: a fresh test user must accept privacy policy and terms of service once.
	const consentRequest = ( result.requests || [] )
		.find( ( r: { id: string } ) => r.id === 'BlueSpicePrivacyConsentAuthenticationRequest' );
	if ( result.status === 'UI' && consentRequest ) {
		const form: Record<string, string> = {
			action: 'clientlogin', format: 'json', logincontinue: '1', logintoken,
		};
		for ( const field of Object.keys( consentRequest.fields ) ) {
			form[ field ] = '1';
		}
		result = ( await ( await page.request.post( 'api.php', { form } ) ).json() ).clientlogin || {};
	}

	if ( result.status !== 'PASS' ) {
		throw new Error( `Login of ${ user } failed: ${ result.status } ${ result.message || '' }` );
	}

	// BlueSpice shows a cookie consent banner that covers the UI; accept only mandatory cookies
	// once so the decision (cookie + localStorage) is stored with the session. Special pages may
	// not show the banner, so use a content page. On a slow wiki the banner can take a while.
	await page.goto( 'index.php?title=Main_Page&uselang=en' );
	const consent = page.getByRole( 'button', { name: 'Accept only mandatory cookies' } );
	await expect( async () => {
		if ( await consent.isVisible() ) {
			await consent.click( { timeout: 5000 } );
		}
		const cookies = await page.context().cookies();
		expect( cookies.some( ( c ) => c.name.endsWith( 'MWCookieConsent' ) ), `cookie consent of ${ user }` ).toBe( true );
	} ).toPass( { timeout: 30000 } );
}

setup( 'log in all users', async ( { browser, baseURL } ) => {
	const users = getUsers();
	const password = process.env.E2E_PASSWORD;
	if ( !users.length || !password ) {
		throw new Error( 'E2E_USERS and E2E_PASSWORD must be set (use run-e2e.sh)' );
	}
	for ( const user of users ) {
		const context = await browser.newContext();
		const page = await context.newPage();
		await logIn( page, baseURL as string, user, password );
		await context.storageState( { path: storageStateOf( user ) } );
		await context.close();
	}
} );
