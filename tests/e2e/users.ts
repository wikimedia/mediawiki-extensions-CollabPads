/**
 * Test users: E2E_USERS is a comma-separated list of accounts that share E2E_PASSWORD
 * (see create-users.sh). Their sessions are stored in .auth/ by auth.setup.ts.
 */
export function getUsers(): string[] {
	return ( process.env.E2E_USERS || '' )
		.split( ',' )
		.map( ( name ) => name.trim() )
		.filter( Boolean );
}

export function storageStateOf( user: string ): string {
	return `.auth/${ user.replace( /[^A-Za-z0-9_-]/g, '_' ) }.json`;
}

/** Number of users the concurrency test needs */
export const MIN_USERS = Number( process.env.E2E_MIN_USERS || 5 );
