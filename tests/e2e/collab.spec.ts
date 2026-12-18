import { test, expect } from '@playwright/test';
import { getUsers, MIN_USERS } from './users';
import {
	type Editor, createPage, documentText, expectConvergence, expectNoSyncErrors, openEditor, paragraphTexts, saveRecordings,
	sortedCharacters, startEmptySession, startSession, typeInParagraph, uniqueTitle, waitUntilConfirmed,
} from './collab';

test.describe( 'CollabPads', () => {
	let editors: Editor[] = [];

	test.afterEach( async () => {
		await Promise.all( editors.map( ( e ) => e.context.close() ) );
		editors = [];
		saveRecordings();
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

		// And again, everybody at the end of the first paragraph, which forces rebasing.
		// Text typed at the same spot at the same time may interleave, but no character
		// may get lost or land elsewhere.
		const texts2 = editors.map( ( e, i ) => ` [${ i }]` );
		await Promise.all( editors.map( ( e, i ) => typeInParagraph( e, 1, texts2[ i ] ) ) );
		const firstParagraph = `Paragraph 1${ texts[ 0 ] }`;
		await expect.poll( async () => {
			const text = ( await paragraphTexts( editors[ 0 ] ) )[ 0 ];
			return text.startsWith( firstParagraph ) ? sortedCharacters( text.slice( firstParagraph.length ) ) : text;
		}, { timeout: 60000, intervals: [ 500 ] } ).toBe( sortedCharacters( texts2.join( '' ) ) );
		const added = ( await paragraphTexts( editors[ 0 ] ) )[ 0 ];
		await expectConvergence( editors, [ added ] );

		// A user who leaves and joins again gets the same document
		const leaving = editors.pop() as Editor;
		await waitUntilConfirmed( leaving );
		await leaving.context.close();
		editors.push( await openEditor( browser, leaving.user, title ) );
		await expectConvergence( editors, [ ...texts, added ] );
		expectNoSyncErrors( editors );
	} );

	test( 'a user who joins while the others type and types right away keeps the text in place', async ( { browser } ) => {
		const users = getUsers();
		test.skip( users.length < 3, 'needs 3 users in E2E_USERS' );
		const title = uniqueTitle( 'CollabPads E2E late joiner' );

		// All but the last user are in the session
		const joiner = users[ users.length - 1 ];
		editors.push( await startSession( browser, users[ 0 ], title, users.length ) );
		editors.push( ...await Promise.all( users.slice( 1, -1 ).map( ( user ) => openEditor( browser, user, title ) ) ) );
		await expectConvergence( editors, [ `Paragraph ${ users.length }` ] );

		// They type while the last user joins, who starts typing as soon as the editor is ready.
		// Long texts keep the others typing until then.
		const marker = Date.now().toString( 36 );
		const texts = users.map( ( user, i ) => ` typed by ${ user } ${ marker }-${ i }` +
			( i < users.length - 1 ? ' and more'.repeat( 25 ) : '' ) );
		await Promise.all( [
			...editors.map( ( e, i ) => typeInParagraph( e, i + 1, texts[ i ] ) ),
			( async () => {
				const late = await openEditor( browser, joiner, title );
				editors.push( late );
				await typeInParagraph( late, users.length, texts[ users.length - 1 ] );
			} )(),
		] );

		const expected = texts.map( ( text, i ) => `Paragraph ${ i + 1 }${ text }` );
		await expectConvergence( editors, expected );
		for ( const editor of editors ) {
			expect( await paragraphTexts( editor ), `paragraphs of ${ editor.user }` ).toEqual( expected );
		}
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

	test( 'text kept for a dialog stays the same while changes of others are rebased', async ( { browser } ) => {
		const users = getUsers();
		test.skip( users.length < 2, 'needs 2 users in E2E_USERS' );
		const title = uniqueTitle( 'CollabPads E2E rebase' );

		// A is slow, so its changes are not confirmed yet when the changes of B arrive
		const a = await startEmptySession( browser, users[ 0 ], title, 800 );
		editors.push( a );
		for ( const n of [ 1, 2, 3 ] ) {
			await a.page.keyboard.type( `Paragraph ${ n }`, { delay: 10 } );
			if ( n < 3 ) {
				await a.page.keyboard.press( 'Enter' );
			}
		}
		await waitUntilConfirmed( a );
		const b = await openEditor( browser, users[ 1 ], title, true, 0 );
		editors.push( b );
		await expect.poll( () => documentText( b ) ).toContain( 'Paragraph 3' );

		// Count the changes of B that A has to rebase its own changes onto
		await a.page.evaluate( () => {
			const win = window as any;
			const synchronizer = win.ve.init.target.getSurface().getModel().synchronizer;
			win.e2eRebases = 0;
			const acceptChange = synchronizer.acceptChange;
			synchronizer.acceptChange = function ( change: any ) {
				if ( change.firstAuthorId() !== this.getAuthorId() &&
					this.getChangeSince( this.commitLength, false ).getLength() > 0 ) {
					win.e2eRebases++;
				}
				return acceptChange.call( this, change );
			};
		} );
		for ( let round = 1; round <= 3; round++ ) {
			// A types a word and keeps it in a fragment, like a dialog (e.g. the link dialog)
			// keeps the selected text while it is open
			const word = `w${ round }x`;
			await typeInParagraph( a, 2, ` ${ word }` );
			expect( await a.page.evaluate( ( length ) => {
				const win = window as any;
				const model = win.ve.init.target.getSurface().getModel();
				const end = model.getSelection().getCoveringRange().end;
				win.e2eFragment = model.getLinearFragment( new win.ve.Range( end - length, end ) );
				return win.e2eFragment.getText();
			}, word.length ) ).toBe( word );

			// B types before the word while A goes on typing after it
			await Promise.all( [ typeInParagraph( b, 1, ' BBBBB' ), typeInParagraph( a, 3, ' AAAAA' ) ] );
			await waitUntilConfirmed( b );
			await waitUntilConfirmed( a );
			await expect.poll( () => documentText( a ) ).toContain( `Paragraph 1${ ' BBBBB'.repeat( round ) }` );
			expect( await a.page.evaluate( () => ( window as any ).e2eRebases ), 'rebases' ).toBeGreaterThanOrEqual( round );
			expect( await a.page.evaluate( () => ( window as any ).e2eFragment.getText() ), `round ${ round }` ).toBe( word );
		}
		await expectConvergence( editors, [ `Paragraph 1${ ' BBBBB'.repeat( 3 ) }`, 'Paragraph 2 w1x w2x w3x', `Paragraph 3${ ' AAAAA'.repeat( 3 ) }` ] );
		expectNoSyncErrors( editors );
	} );

	test( 'a session on a page with content starts with the cursor at the top', async ( { browser } ) => {
		const users = getUsers();
		const title = uniqueTitle( 'CollabPads E2E existing page' );
		const paragraphs = Array.from( { length: 80 }, ( _, i ) => `Existing paragraph ${ i + 1 }` );
		await createPage( browser, users[ 0 ], title, paragraphs.join( '\n\n' ) );

		// The content of the page is loaded with Parsoid into the new session
		const editor = await openEditor( browser, users[ 0 ], title );
		editors.push( editor );
		await expect.poll( () => documentText( editor ) ).toContain( 'Existing paragraph 80' );
		const start = await editor.page.evaluate( () => {
			const surface = ( window as any ).ve.init.target.getSurface();
			const model = surface.getModel();
			const range = model.getSelection().getRange();
			const firstParagraph = surface.getView().$attachedRootNode.find( '.ve-ce-paragraphNode' )[ 0 ];
			return {
				selection: range ? [ range.start, range.end ] : null,
				firstContentOffset: model.getDocument().data.getNearestContentOffset( model.getAttachedRoot().getOffset(), 1 ),
				firstParagraphTop: firstParagraph.getBoundingClientRect().top,
				viewportHeight: window.innerHeight,
			};
		} );
		// Not the whole document selected: a cursor at the start, in view
		expect( start.selection, 'selection' ).toEqual( [ start.firstContentOffset, start.firstContentOffset ] );
		expect( start.firstParagraphTop, 'top of the first paragraph' ).toBeGreaterThanOrEqual( 0 );
		expect( start.firstParagraphTop, 'top of the first paragraph' ).toBeLessThan( start.viewportHeight );
	} );

	test( 'a user who joins a running session does not see the invitation to join it', async ( { browser } ) => {
		const users = getUsers();
		test.skip( users.length < 2, 'needs 2 users in E2E_USERS' );
		const title = uniqueTitle( 'CollabPads E2E SaferEdit' );

		editors.push( await startSession( browser, users[ 0 ], title, 1 ) );
		const b = await openEditor( browser, users[ 1 ], title );
		editors.push( b );
		// BlueSpiceSaferEdit puts its warning into the page, as there is a session
		const warning = b.page.locator( '[data-mwstake-alert-id="bs-saferedit-warning"]' );
		await expect( warning, 'warning of BlueSpiceSaferEdit' ).toHaveCount( 1 );
		await expect( warning ).toContainText( '"Edit together" mode' );
		await expect( warning ).toBeHidden();
	} );
} );
