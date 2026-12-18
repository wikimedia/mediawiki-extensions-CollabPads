/**
 * Helpers of the E2E tests: browsers of users in "Edit together" mode, their screen
 * recordings and checks of the documents they see
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { storageStateOf } from './users';

// E2E_VIDEO=1 records the screen of every user, for stitch-videos.mjs to combine them into one
// video. Playwright's own videos can't be used: they fall behind real time whenever the page
// repaints faster than 25 times a second, e.g. while typing, so they don't play in sync.
const RECORD_VIDEO = process.env.E2E_VIDEO === '1';
// E2E_CPU_SLOWDOWN=<n> makes the browsers n times slower, like a slow computer
const CPU_SLOWDOWN = Number( process.env.E2E_CPU_SLOWDOWN ) || 1;
// E2E_WELCOME_DIALOG=1 shows the welcome dialog of "Edit together" mode, also to users who
// turned it off, by changing their options in the page
const WELCOME_DIALOG = process.env.E2E_WELCOME_DIALOG === '1';

/**
 * E2E_LATENCY_MS delays the traffic between the browsers and the servers, like a distant server
 *
 * @param fallback Delay in milliseconds if E2E_LATENCY_MS is not set
 * @return Delay in milliseconds, in each direction
 */
export function latencyFromEnv( fallback = 0 ): number {
	const value = process.env.E2E_LATENCY_MS;
	return value === undefined || value === '' ? fallback : Math.max( 0, Number( value ) || 0 );
}

const LATENCY_MS = latencyFromEnv();

interface Recording {
	user: string;
	/** Folder of the frames, relative to the videos folder of the test */
	dir: string;
	/** Frames with the time (seconds since the epoch) they were shown at */
	frames: { file: string; time: number }[];
	/** Time the browser was closed */
	end?: number;
}

export interface Editor {
	user: string;
	context: BrowserContext;
	page: Page;
	errors: string[];
}

/** Screen recordings of the running test, in the order the users opened their browser */
let recordings: Recording[] = [];

/**
 * Record the screen of the page as JPEG frames with the time each frame was shown
 *
 * @param page
 * @param user
 */
async function startRecording( page: Page, user: string ): Promise<void> {
	const recording: Recording = {
		user,
		dir: `${ String( recordings.length + 1 ).padStart( 2, '0' ) }-${ user.replace( /[^A-Za-z0-9_-]/g, '_' ) }`,
		frames: [],
	};
	recordings.push( recording );
	const dir = test.info().outputPath( 'videos', recording.dir );
	mkdirSync( dir, { recursive: true } );
	page.context().on( 'close', () => {
		recording.end = Date.now() / 1000;
	} );
	// Chrome sends a frame whenever the screen changed, once the previous one was acknowledged
	const cdp = await page.context().newCDPSession( page );
	cdp.on( 'Page.screencastFrame', ( { data, metadata, sessionId } ) => {
		const file = `${ String( recording.frames.length ).padStart( 6, '0' ) }.jpg`;
		writeFileSync( join( dir, file ), data, 'base64' );
		recording.frames.push( { file, time: metadata.timestamp ?? Date.now() / 1000 } );
		cdp.send( 'Page.screencastFrameAck', { sessionId } ).catch( () => null );
	} );
	await cdp.send( 'Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 1280, maxHeight: 720 } );
}

/**
 * List the frames of all recordings of the test in videos/videos.json. Call this after all
 * browsers of the test are closed.
 */
export function saveRecordings(): void {
	if ( recordings.length ) {
		writeFileSync( test.info().outputPath( 'videos', 'videos.json' ), JSON.stringify( recordings ) );
	}
	recordings = [];
}

/**
 * Delay all messages of the page's WebSockets, keeping their order. Runs in the browser.
 *
 * @param latency Delay in milliseconds, in each direction
 */
function delayWebSockets( latency: number ): void {
	const NativeWebSocket = window.WebSocket;
	window.WebSocket = class extends NativeWebSocket {
		public constructor( url: string | URL, protocols?: string | string[] ) {
			super( url, protocols );
			( window as any ).e2eDelayedWebSockets = ( ( window as any ).e2eDelayedWebSockets || 0 ) + 1;
			let onmessage: ( ( event: MessageEvent ) => void ) | null = null;
			const listeners = new Set<EventListenerOrEventListenerObject>();
			const nativeAdd = this.addEventListener.bind( this );
			const nativeRemove = this.removeEventListener.bind( this );
			nativeAdd( 'message', ( event ) => setTimeout( () => {
				onmessage?.call( this, event as MessageEvent );
				for ( const listener of listeners ) {
					if ( typeof listener === 'function' ) {
						listener.call( this, event );
					} else {
						listener.handleEvent( event );
					}
				}
			}, latency ) );
			Object.defineProperty( this, 'onmessage', {
				get: () => onmessage,
				set: ( handler ) => {
					onmessage = handler;
				},
			} );
			this.addEventListener = ( type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions ) => {
				if ( type === 'message' ) {
					listeners.add( listener );
				} else {
					nativeAdd( type, listener, options );
				}
			};
			this.removeEventListener = ( type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions ) => {
				if ( type === 'message' ) {
					listeners.delete( listener );
				} else {
					nativeRemove( type, listener, options );
				}
			};
		}

		public send( data: Parameters<WebSocket[ 'send' ]>[ 0 ] ): void {
			setTimeout( () => {
				if ( this.readyState === NativeWebSocket.OPEN ) {
					super.send( data );
				}
			}, latency );
		}
	};
}

export function uniqueTitle( prefix: string ): string {
	return `${ prefix } ${ Date.now() }-${ Math.floor( Math.random() * 1e6 ) }`;
}

/**
 * Create a page with the given wikitext through the API, as the user
 *
 * @param browser
 * @param user
 * @param title
 * @param text
 */
export async function createPage( browser: Browser, user: string, title: string, text: string ): Promise<void> {
	const context = await browser.newContext( { storageState: storageStateOf( user ) } );
	try {
		const tokens = await ( await context.request.get( 'api.php?action=query&meta=tokens&format=json' ) ).json();
		const response = await context.request.post( 'api.php', {
			form: {
				action: 'edit', title, text, createonly: '1', format: 'json',
				token: tokens.query.tokens.csrftoken,
			},
		} );
		const result = await response.json();
		expect( result.edit?.result, `creating ${ title }: ${ JSON.stringify( result ) }` ).toBe( 'Success' );
	} finally {
		await context.close();
	}
}

/**
 * Open the page in "Edit together" mode and wait until the client is synchronized
 *
 * @param browser
 * @param user
 * @param title
 * @param withContent Also wait until the document has content (users joining a session)
 * @param latency Delay of the traffic to and from the servers in milliseconds, in each direction
 * @return The editor of the user
 */
export async function openEditor(
	browser: Browser, user: string, title: string, withContent = true, latency = LATENCY_MS,
): Promise<Editor> {
	const context = await browser.newContext( { storageState: storageStateOf( user ) } );
	if ( latency > 0 ) {
		await context.addInitScript( delayWebSockets, latency );
	}
	if ( WELCOME_DIALOG ) {
		// The page sets the user's options inline; "0" would count as true, so use 0
		await context.route( /\/index\.php\?.*veaction=collab-edit/, async ( route ) => {
			const response = await route.fetch();
			const body = ( await response.text() )
				.replace( /("collabPads-startSessionDialog-dontShowAgain":)(?:1|true|"1")/g, '$10' );
			await route.fulfill( { response, body } );
		} );
	}
	const page = await context.newPage();
	if ( CPU_SLOWDOWN > 1 || latency > 0 ) {
		const cdp = await context.newCDPSession( page );
		if ( CPU_SLOWDOWN > 1 ) {
			await cdp.send( 'Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN } );
		}
		if ( latency > 0 ) {
			// Requests of the page (the WebSocket messages are delayed by delayWebSockets)
			await cdp.send( 'Network.enable' );
			await cdp.send( 'Network.emulateNetworkConditions', {
				offline: false, latency: 2 * latency, downloadThroughput: -1, uploadThroughput: -1,
			} );
		}
	}
	if ( RECORD_VIDEO ) {
		await startRecording( page, user );
	}
	const errors: string[] = [];
	page.on( 'console', ( msg ) => {
		if ( msg.type() === 'error' ) {
			errors.push( msg.text() );
		}
	} );
	page.on( 'pageerror', ( e ) => errors.push( e.message ) );
	// The cookie banner covers the page. It should not show up (the consent is stored with the
	// session), but if it does, Playwright answers it before the next action.
	await page.addLocatorHandler( page.getByRole( 'button', { name: 'Accept only mandatory cookies' } ), async ( consent ) => {
		await consent.click();
	} );
	await page.goto( `index.php?title=${ encodeURIComponent( title ) }&veaction=collab-edit&uselang=en` );
	// The welcome dialog of "Edit together" mode, shown until dismissed for good
	const dialog = page.getByRole( 'dialog' ).filter( { hasText: 'Welcome to "Edit together" mode!' } );
	await dialog.waitFor( { timeout: 10000 } ).catch( () => null );
	if ( await dialog.isVisible().catch( () => false ) ) {
		await dialog.getByRole( 'button', { name: 'Start' } ).click();
	}
	await page.waitForFunction( ( content ) => {
		const surface = ( window as any ).ve?.init?.target?.getSurface?.();
		const sync = surface?.getModel?.().synchronizer;
		return !!( sync && sync.initialized && sync.synchronized && !surface.getModel().isReadOnly() &&
			( !content || surface.getModel().getDocument().getCompleteHistoryLength() > 0 ) );
	}, withContent, { timeout: 60000 } );
	if ( latency > 0 ) {
		expect( await page.evaluate( () => ( window as any ).e2eDelayedWebSockets ), 'delayed WebSockets' ).toBeGreaterThan( 0 );
	}
	return { user, context, page, errors };
}

/**
 * Plain text of the document model of the editor
 *
 * @param editor
 * @return Text
 */
export async function documentText( editor: Editor ): Promise<string> {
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
export async function waitUntilConfirmed( editor: Editor ): Promise<void> {
	await editor.page.waitForFunction( () => {
		const sync = ( window as any ).ve.init.target.getSurface().getModel().synchronizer;
		return sync.synchronized && sync.commitLength === sync.doc.completeHistory.getLength();
	}, null, { timeout: 30000 } );
}

/**
 * Open a new page in "Edit together" mode and put the cursor into its empty document
 *
 * New pages are used because loading the content of an existing page into a session needs
 * Parsoid, which other extensions can break on a dev wiki.
 *
 * @param browser
 * @param user
 * @param title
 * @param latency See openEditor()
 * @return The editor of the user
 */
export async function startEmptySession(
	browser: Browser, user: string, title: string, latency = LATENCY_MS,
): Promise<Editor> {
	const editor = await openEditor( browser, user, title, false, latency );
	// The empty document has no node to click into: focus it and put the cursor at its start.
	// A dialog that closes later (e.g. the welcome dialog) moves the focus back to where it was
	// when the dialog opened, so check that the focus stays in the document.
	await expect( async () => {
		const focused = await editor.page.evaluate( async () => {
			const surface = ( window as any ).ve.init.target.getSurface();
			const model = surface.getModel();
			const offset = model.getDocument().data.getNearestContentOffset( 0, 1 );
			surface.getView().focus();
			model.setLinearSelection( new ( window as any ).ve.Range( Math.max( offset, 1 ) ) );
			await new Promise( ( resolve ) => {
				setTimeout( resolve, 500 );
			} );
			return !!document.activeElement?.closest( '.ve-ce-surface' );
		} );
		expect( focused, 'focus in the document' ).toBe( true );
	} ).toPass( { timeout: 15000 } );
	return editor;
}

/**
 * Start a session on a new page and write the paragraphs "Paragraph 1" ... "Paragraph <n>"
 *
 * @param browser
 * @param user
 * @param title
 * @param paragraphs
 * @return The editor of the user
 */
export async function startSession( browser: Browser, user: string, title: string, paragraphs: number ): Promise<Editor> {
	const editor = await startEmptySession( browser, user, title );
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
export async function typeInParagraph( editor: Editor, n: number, text: string ): Promise<void> {
	const paragraph = editor.page.locator( '.ve-ce-surface .ve-ce-paragraphNode' )
		// eslint-disable-next-line security/detect-non-literal-regexp
		.filter( { hasText: new RegExp( `^Paragraph ${ n }\\b` ) } );
	await paragraph.click();
	await editor.page.keyboard.press( 'End' );
	await editor.page.keyboard.type( text, { delay: 30 } );
}

/**
 * Wait until the documents of all editors contain the expected texts, then check that the
 * editors have exactly the same document (see expectSameDocument())
 *
 * @param editors
 * @param expected
 */
export async function expectConvergence( editors: Editor[], expected: string[] ): Promise<void> {
	await expect.poll( async () => {
		const texts = await Promise.all( editors.map( documentText ) );
		const same = texts.every( ( t ) => t === texts[ 0 ] );
		const complete = expected.every( ( e ) => texts[ 0 ].includes( e ) );
		return same && complete ? 'converged' : texts.join( '\n---\n' );
	}, { timeout: 60000, intervals: [ 500 ] } ).toBe( 'converged' );
	await expectSameDocument( editors );
}

/**
 * The complete document model of the editor, as JSON
 *
 * Every item of the linear data with all attributes, including the internal list (e.g.
 * references and notes) and metadata. Hashes of the store (annotations, original HTML) are
 * replaced by the values they stand for. Only what VisualEditor keeps for the client that
 * loaded the document is left out, like the number of changes since it was loaded
 * (ve.dm.Document#getFullData).
 *
 * @param editor
 * @return One line of JSON per item of the linear data
 */
export async function documentModel( editor: Editor ): Promise<string[]> {
	return editor.page.evaluate( () => {
		const doc = ( window as any ).ve.init.target.getSurface().getModel().getDocument();
		const store = doc.getStore();
		const html = ( node: any ): string => node.outerHTML ?? node.textContent;
		const value = ( hash: string ): unknown => {
			const v = store.value( hash );
			if ( v === undefined ) {
				return `missing in the store: ${ hash }`;
			}
			// Annotations are stored as models, their data is the element
			if ( v && v.element ) {
				return v.element;
			}
			if ( Array.isArray( v ) ) {
				return v.map( ( item ) => item && item.nodeType ? html( item ) : item );
			}
			return v && v.nodeType ? html( v ) : v;
		};
		return doc.getFullData().map( ( item: any ) => {
			if ( typeof item === 'string' ) {
				return JSON.stringify( item );
			}
			if ( Array.isArray( item ) ) {
				return JSON.stringify( [ item[ 0 ], item[ 1 ].map( value ) ] );
			}
			const element = { ...item };
			if ( element.annotations ) {
				element.annotations = element.annotations.map( value );
			}
			if ( element.originalDomElementsHash ) {
				element.originalDomElements = value( element.originalDomElementsHash );
				delete element.originalDomElementsHash;
			}
			return JSON.stringify( element );
		} );
	} );
}

/**
 * Wait until all editors have their changes confirmed and exactly the same document model
 * (see documentModel())
 *
 * @param editors
 */
export async function expectSameDocument( editors: Editor[] ): Promise<void> {
	await Promise.all( editors.map( waitUntilConfirmed ) );
	await expect.poll( async () => {
		const models = await Promise.all( editors.map( documentModel ) );
		const differences = editors.slice( 1 ).map( ( editor, i ) => {
			const model = models[ i + 1 ];
			const length = Math.max( model.length, models[ 0 ].length );
			let at = 0;
			while ( at < length && model[ at ] === models[ 0 ][ at ] ) {
				at++;
			}
			if ( at === length ) {
				return null;
			}
			// Show where the documents start to differ
			const part = ( items: string[] ): string => items.slice( Math.max( 0, at - 3 ), at + 4 ).join( '\n    ' );
			return `${ editor.user } differs from ${ editors[ 0 ].user } at item ${ at } ` +
				`(${ model.length } and ${ models[ 0 ].length } items):\n` +
				`  ${ editor.user }:\n    ${ part( model ) }\n  ${ editors[ 0 ].user }:\n    ${ part( models[ 0 ] ) }`;
		} ).filter( Boolean );
		return differences.length ? differences.join( '\n' ) : 'same';
	}, {
		message: `document models of ${ editors.map( ( e ) => e.user ).join( ', ' ) }`,
		timeout: 90000,
		intervals: [ 1000 ],
	} ).toBe( 'same' );
}

/**
 * @param text
 * @return The characters of the text, sorted
 */
export function sortedCharacters( text: string ): string {
	return [ ...text ].sort().join( '' );
}

/**
 * Text of every top-level paragraph of the document model of the editor
 *
 * @param editor
 * @return Texts
 */
export async function paragraphTexts( editor: Editor ): Promise<string[]> {
	return editor.page.evaluate( () => {
		const doc = ( window as any ).ve.init.target.getSurface().getModel().getDocument();
		return doc.getDocumentNode().children
			.filter( ( node: any ) => node.getType() === 'paragraph' )
			.map( ( node: any ) => doc.data.getText( false, node.getRange() ) );
	} );
}

export function expectNoSyncErrors( editors: Editor[] ): void {
	for ( const editor of editors ) {
		const syncErrors = editor.errors.filter( ( e ) => /out of sync|Invalid change|history does not match/i.test( e ) );
		expect( syncErrors, `console errors of ${ editor.user }` ).toEqual( [] );
	}
}
