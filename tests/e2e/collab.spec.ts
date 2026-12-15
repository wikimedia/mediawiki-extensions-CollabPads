import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { getUsers, storageStateOf, MIN_USERS } from './users';

interface Editor {
	user: string;
	context: BrowserContext;
	page: Page;
	errors: string[];
}

function uniqueTitle( prefix: string ): string {
	return `${ prefix } ${ Date.now() }-${ Math.floor( Math.random() * 1e6 ) }`;
}

/**
 * Open the page in "Edit together" mode and wait until the client is synchronized
 *
 * @param browser
 * @param user
 * @param title
 * @param withContent Also wait until the document has content (users joining a session)
 * @return The editor of the user
 */
async function openEditor( browser: Browser, user: string, title: string, withContent = true ): Promise<Editor> {
	const context = await browser.newContext( { storageState: storageStateOf( user ) } );
	const page = await context.newPage();
	const errors: string[] = [];
	page.on( 'console', ( msg ) => {
		if ( msg.type() === 'error' ) {
			errors.push( msg.text() );
		}
	} );
	page.on( 'pageerror', ( e ) => errors.push( e.message ) );
	await page.goto( `index.php?title=${ encodeURIComponent( title ) }&veaction=collab-edit&uselang=en` );
	// The welcome dialog of "Edit together" mode, shown until dismissed for good
	const dialog = page.getByRole( 'dialog' ).filter( { hasText: 'Welcome to "Edit together" mode!' } );
	await dialog.waitFor( { timeout: 10000 } ).catch( () => null );
	if ( await dialog.isVisible().catch( () => false ) ) {
		await dialog.getByRole( 'button', { name: 'Start' } ).click();
	}
	// The cookie banner covers the bottom of the page
	const consent = page.getByRole( 'button', { name: 'Accept only mandatory cookies' } );
	if ( await consent.isVisible().catch( () => false ) ) {
		await consent.click( { timeout: 5000 } ).catch( () => null );
	}
	await page.waitForFunction( ( content ) => {
		const surface = ( window as any ).ve?.init?.target?.getSurface?.();
		const sync = surface?.getModel?.().synchronizer;
		return !!( sync && sync.initialized && sync.synchronized && !surface.getModel().isReadOnly() &&
			( !content || surface.getModel().getDocument().getCompleteHistoryLength() > 0 ) );
	}, withContent, { timeout: 60000 } );
	return { user, context, page, errors };
}

/**
 * Plain text of the document model of the editor
 *
 * @param editor
 * @return Text
 */
async function documentText( editor: Editor ): Promise<string> {
	return editor.page.evaluate( () => {
		const doc = ( window as any ).ve.init.target.getSurface().getModel().getDocument();
		return doc.data.getText( false, doc.getDocumentRange() );
	} );
}

/**
 * Wait until the server confirmed all local changes of the editor
 *
 * @param editor
 */
async function waitUntilConfirmed( editor: Editor ): Promise<void> {
	await editor.page.waitForFunction( () => {
		const sync = ( window as any ).ve.init.target.getSurface().getModel().synchronizer;
		return sync.synchronized && sync.commitLength === sync.doc.completeHistory.getLength();
	}, null, { timeout: 30000 } );
}

/**
 * Start a session on a new page and write the paragraphs "Paragraph 1" ... "Paragraph <n>"
 *
 * New pages are used because loading the content of an existing page into a session needs
 * Parsoid, which other extensions can break on a dev wiki.
 *
 * @param browser
 * @param user
 * @param title
 * @param paragraphs
 * @return The editor of the user
 */
async function startSession( browser: Browser, user: string, title: string, paragraphs: number ): Promise<Editor> {
	const editor = await openEditor( browser, user, title, false );
	// The empty document has no node to click into: focus it and put the cursor at its start
	await editor.page.evaluate( () => {
		const surface = ( window as any ).ve.init.target.getSurface();
		const model = surface.getModel();
		const offset = model.getDocument().data.getNearestContentOffset( 0, 1 );
		surface.getView().focus();
		model.setLinearSelection( new ( window as any ).ve.Range( Math.max( offset, 1 ) ) );
	} );
	for ( let i = 1; i <= paragraphs; i++ ) {
		await editor.page.keyboard.type( `Paragraph ${ i }`, { delay: 10 } );
		if ( i < paragraphs ) {
			await editor.page.keyboard.press( 'Enter' );
		}
	}
	await expect.poll( () => documentText( editor ) ).toContain( `Paragraph ${ paragraphs }` );
	await waitUntilConfirmed( editor );
	return editor;
}

/**
 * Put the cursor at the end of the paragraph that starts with "Paragraph <n>" and type
 *
 * @param editor
 * @param n
 * @param text
 */
async function typeInParagraph( editor: Editor, n: number, text: string ): Promise<void> {
	const paragraph = editor.page.locator( '.ve-ce-surface .ve-ce-paragraphNode' )
		// eslint-disable-next-line security/detect-non-literal-regexp
		.filter( { hasText: new RegExp( `^Paragraph ${ n }\\b` ) } );
	await paragraph.click();
	await editor.page.keyboard.press( 'End' );
	await editor.page.keyboard.type( text, { delay: 30 } );
}

async function expectConvergence( editors: Editor[], expected: string[] ): Promise<void> {
	await expect.poll( async () => {
		const texts = await Promise.all( editors.map( documentText ) );
		const same = texts.every( ( t ) => t === texts[ 0 ] );
		const complete = expected.every( ( e ) => texts[ 0 ].includes( e ) );
		return same && complete ? 'converged' : texts.join( '\n---\n' );
	}, { timeout: 60000, intervals: [ 500 ] } ).toBe( 'converged' );
}

function expectNoSyncErrors( editors: Editor[] ): void {
	for ( const editor of editors ) {
		const syncErrors = editor.errors.filter( ( e ) => /out of sync|Invalid change|history does not match/i.test( e ) );
		expect( syncErrors, `console errors of ${ editor.user }` ).toEqual( [] );
	}
}

test.describe( 'CollabPads', () => {
	let editors: Editor[] = [];

	test.afterEach( async () => {
		await Promise.all( editors.map( ( e ) => e.context.close() ) );
		editors = [];
	} );

	test( 'users edit the same page concurrently and see the same document', async ( { browser } ) => {
		const users = getUsers();
		test.skip( users.length < MIN_USERS, `needs ${ MIN_USERS } users in E2E_USERS, has ${ users.length }` );
		const title = uniqueTitle( 'CollabPads E2E concurrent' );

		// The first user starts the session and writes the initial content. Others join afterwards.
		editors.push( await startSession( browser, users[ 0 ], title, users.length ) );
		editors.push( ...await Promise.all( users.slice( 1 ).map( ( user ) => openEditor( browser, user, title ) ) ) );
		await expectConvergence( editors, [ `Paragraph ${ users.length }` ] );

		// Everybody types at the same time, each in their own paragraph
		const marker = Date.now().toString( 36 );
		const texts = editors.map( ( e, i ) => ` typed by ${ e.user } ${ marker }-${ i }` );
		await Promise.all( editors.map( ( e, i ) => typeInParagraph( e, i + 1, texts[ i ] ) ) );
		await expectConvergence( editors, texts );

		// And again, everybody in the first paragraph, which forces rebasing
		const texts2 = editors.map( ( e, i ) => ` [${ i }]` );
		await Promise.all( editors.map( ( e, i ) => typeInParagraph( e, 1, texts2[ i ] ) ) );
		await expectConvergence( editors, texts2 );

		// A user who leaves and joins again gets the same document
		const leaving = editors.pop() as Editor;
		await waitUntilConfirmed( leaving );
		await leaving.context.close();
		editors.push( await openEditor( browser, leaving.user, title ) );
		await expectConvergence( editors, [ ...texts, ...texts2 ] );
		expectNoSyncErrors( editors );
	} );

	test( 'a client reconnects after losing the connection and keeps its changes', async ( { browser } ) => {
		const users = getUsers();
		test.skip( users.length < 2, 'needs 2 users in E2E_USERS' );
		const title = uniqueTitle( 'CollabPads E2E reconnect' );

		const a = await startSession( browser, users[ 0 ], title, 2 );
		editors.push( a );
		const b = await openEditor( browser, users[ 1 ], title );
		editors.push( b );

		// Drop the connection of A, like a network failure does
		await a.page.evaluate( () => {
			( window as any ).ve.init.target.getSurface().getModel().synchronizer.socket.io.engine.close();
		} );
		await expect( a.page.locator( '#mw-notification-area' ).getByText( 'The connection to the collaboration server was lost' ) ).toBeVisible();

		// Both type while A is offline
		const marker = Date.now().toString( 36 );
		await Promise.all( [
			typeInParagraph( a, 1, ` offline ${ marker }` ),
			typeInParagraph( b, 2, ` online ${ marker }` ),
		] );

		await expect( a.page.locator( '#mw-notification-area' ).getByText( 'The connection to the collaboration server was restored.' ) ).toBeVisible();
		await expectConvergence( editors, [ ` offline ${ marker }`, ` online ${ marker }` ] );

		// Editing goes on after the reconnect
		await typeInParagraph( a, 2, ' after' );
		await expectConvergence( editors, [ ` online ${ marker } after` ] );
		expectNoSyncErrors( editors );

		// Both are credited as contributors, also by the reconnected client
		const credited = ( editor: Editor ): Promise<string[]> => editor.page.evaluate( () => ( window as any ).ve.init.target
			.getSurface().getModel().synchronizer.getAuthorsSinceLastChange().slice().sort() );
		const both = [ users[ 0 ], users[ 1 ] ].sort();
		expect( await credited( a ) ).toEqual( both );
		expect( await credited( b ) ).toEqual( both );

		// A user who joins after A left credits A too, but not themselves before editing
		if ( users.length > 2 ) {
			await a.context.close();
			editors.splice( editors.indexOf( a ), 1 );
			const c = await openEditor( browser, users[ 2 ], title );
			editors.push( c );
			expect( await credited( c ) ).toEqual( both );
		}
	} );
} );
