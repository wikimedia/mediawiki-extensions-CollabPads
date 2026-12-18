/**
 * A long session of 12 users who edit rich content at the same time: headings, links, emojis,
 * nested lists, a table, a content droplet and an uploaded image. Some join after the others
 * made changes, one drops out and comes back, one loses the connection, one leaves.
 *
 * Needs a BlueSpice wiki: the users insert a "Note" from BlueSpice ContentDroplets and use the
 * table dialog of BlueSpice. The users need the right to upload files.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { getUsers } from './users';
import {
	type Editor, expectNoSyncErrors, latencyFromEnv, openEditor, saveRecordings, startEmptySession,
	uniqueTitle, waitUntilConfirmed,
} from './collab';
import { gradientPng } from './png';

const USERS = 12;
// A realistic delay for a wiki that is not on the local machine: 100 ms round trip
const LATENCY_MS = latencyFromEnv( 50 );
// How long all users edit at the same time, at least
const CONCURRENT_SECONDS = Number( process.env.E2E_LONG_SESSION_SECONDS ) || 60;

/** Words that one user deletes right next to where another one types */
const DOOMED = ' doomed1 doomed2 doomed3 doomed4';
const TYPING = 'Typing:';
const EMOJIS = 'Emojis:';
const LINKS = 'Links:';
const LIST = 'List:';
const TABLE = 'Table:';
const DROPLET = 'Droplet:';
const IMAGE = 'Image:';
const LOG_1 = 'Log 1:';
const LOG_2 = 'Log 2:';
const SECTION = 'Section:';
const UNDER_HEADING = 'Under the heading:';
const IMAGE_WIDTH = 240;

/** Where the cursor is: text of the paragraph (or other content node) and offset in it */
interface CursorPlace {
	text: string;
	offset: number;
}

async function cursorPlace( page: Page ): Promise<CursorPlace | null> {
	return page.evaluate( () => {
		const ve = ( window as any ).ve;
		const model = ve.init.target.getSurface().getModel();
		const selection = model.getSelection();
		if ( !( selection instanceof ve.dm.LinearSelection ) || !selection.isCollapsed() ) {
			return null;
		}
		const doc = model.getDocument();
		const offset = selection.getRange().start;
		const node = doc.getBranchNodeFromOffset( offset );
		if ( !node || !node.canContainContent() ) {
			return null;
		}
		return { text: doc.data.getText( false, node.getRange() ), offset: offset - node.getRange().start };
	} );
}

function paragraph( page: Page, label: string ): Locator {
	return page.locator( '.ve-ce-surface .ve-ce-paragraphNode' )
		// eslint-disable-next-line security/detect-non-literal-regexp
		.filter( { hasText: new RegExp( `^${ label.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' ) }` ) } );
}

/**
 * Click into the paragraph that starts with the label and move the cursor with the keyboard,
 * like a user. Other users' changes can move the paragraph away under the mouse, so check
 * where the cursor ended up and try again if it is somewhere else.
 *
 * @param editor
 * @param label
 * @param fromStart Put the cursor this many characters after the start of the paragraph,
 *  instead of at its end
 */
async function putCursor( editor: Editor, label: string, fromStart?: number ): Promise<void> {
	const { page } = editor;
	await placeCursor( editor, label, async () => {
		await paragraph( page, label ).click();
		if ( fromStart === undefined ) {
			await page.keyboard.press( 'End' );
		} else {
			await page.keyboard.press( 'Home' );
			for ( let i = 0; i < fromStart; i++ ) {
				await page.keyboard.press( 'ArrowRight' );
			}
		}
	}, ( place ) => place.offset === ( fromStart === undefined ? place.text.length : fromStart ) );
}

/**
 * Move the cursor until it is at the expected place in the paragraph that starts with the label
 *
 * @param editor
 * @param label
 * @param move
 * @param isExpected
 */
async function placeCursor(
	editor: Editor, label: string, move: () => Promise<void>, isExpected: ( place: CursorPlace ) => boolean,
): Promise<void> {
	let last: CursorPlace | null = null;
	try {
		await expect( async () => {
			await move();
			last = await cursorPlace( editor.page );
			expect( !!last && last.text.startsWith( label ) && isExpected( last ) ).toBe( true );
		} ).toPass( { timeout: 30000 } );
	} catch ( e ) {
		throw new Error( `Could not put the cursor of ${ editor.user } into "${ label }", ` +
			`it is at ${ JSON.stringify( last ) }`, { cause: e } );
	}
}

/**
 * Put the cursor before the last characters of the paragraph
 *
 * @param editor
 * @param label Start of the paragraph
 * @param fromEnd Number of characters after the cursor
 */
async function putCursorBeforeEnd( editor: Editor, label: string, fromEnd: number ): Promise<void> {
	const { page } = editor;
	await placeCursor( editor, label, async () => {
		await paragraph( page, label ).click();
		await page.keyboard.press( 'End' );
		for ( let i = 0; i < fromEnd; i++ ) {
			await page.keyboard.press( 'ArrowLeft' );
		}
	}, ( place ) => place.offset === place.text.length - fromEnd );
}

async function typeText( editor: Editor, text: string, delay = 40 ): Promise<void> {
	await editor.page.keyboard.type( text, { delay } );
}

function toolbar( page: Page ): Locator {
	return page.locator( '.oo-ui-toolbar-bar' ).first();
}

/**
 * Turn the paragraph of the cursor into a heading with the "Format paragraph" menu
 *
 * @param page
 * @param tool heading2, heading3, ...
 */
async function formatAs( page: Page, tool: string ): Promise<void> {
	await toolbar( page ).locator( '.oo-ui-menuToolGroup .oo-ui-popupToolGroup-handle' ).first().click();
	await page.locator( `.oo-ui-tool-name-${ tool } .oo-ui-tool-link` ).click();
}

async function insertMenu( page: Page, tool: string ): Promise<void> {
	await toolbar( page ).getByRole( 'button', { name: 'Insert' } ).click();
	await page.locator( `.oo-ui-tool-name-${ tool } .oo-ui-tool-link` ).click();
}

/**
 * Type words until done() says so
 *
 * @param editor
 * @param word Prefix of the numbered words
 * @param done
 * @return The text typed
 */
async function typeUntil( editor: Editor, word: string, done: () => boolean ): Promise<string> {
	let typed = '';
	for ( let i = 1; !done(); i++ ) {
		const text = ` ${ word }${ i }`;
		await typeText( editor, text, 60 );
		typed += text;
	}
	return typed;
}

function tableRows( page: Page ): Locator {
	return page.locator( '.ve-ce-surface .ve-ce-tableNode tr' );
}

/**
 * @param page
 * @param firstCell Text of the first cell of the row
 * @return The row
 */
function tableRow( page: Page, firstCell: string ): Locator {
	return tableRows( page ).filter( {
		// eslint-disable-next-line security/detect-non-literal-regexp
		has: page.locator( ':scope > :first-child', { hasText: new RegExp( `^${ firstCell }$` ) } ),
	} );
}

/**
 * Click the table cell and start editing it, with the cursor at the end of its content
 *
 * @param page
 * @param cell
 */
async function editCell( page: Page, cell: Locator ): Promise<void> {
	const editing = /ve-ce-tableCellNode-editing/;
	await expect( async () => {
		if ( !editing.test( await cell.getAttribute( 'class' ) || '' ) ) {
			await cell.click();
			// Enter in a cell that is already edited would start a new paragraph in it
			if ( !editing.test( await cell.getAttribute( 'class' ) || '' ) ) {
				await page.keyboard.press( 'Enter' );
			}
		}
		await expect( cell ).toHaveClass( editing, { timeout: 2000 } );
	} ).toPass( { timeout: 30000 } );
	await page.keyboard.press( 'End' );
}

/**
 * Select the cell and use a tool of the row or column menu of the table
 *
 * @param page
 * @param cell
 * @param line "row" or "col"
 * @param tool Name of the menu item, e.g. "Insert below"
 */
async function tableLineTool( page: Page, cell: Locator, line: 'row' | 'col', tool: string ): Promise<void> {
	const context = page.locator( `.ve-ui-tableLineContext-${ line }` );
	await expect( async () => {
		await cell.click();
		await context.locator( '.oo-ui-iconElement-icon' ).first().click( { timeout: 2000 } );
		await context.getByRole( 'button', { name: tool } ).click( { timeout: 2000 } );
	} ).toPass( { timeout: 30000 } );
}

/**
 * Structure of the document model: nodes with their main attributes, text and annotations.
 * Equal for all users who see the same document.
 *
 * @param editor
 * @return Structure
 */
async function documentStructure( editor: Editor ): Promise<string> {
	return editor.page.evaluate( () => {
		const doc = ( window as any ).ve.init.target.getSurface().getModel().getDocument();
		const store = doc.getStore();
		const out: string[] = [];
		let annotations = '';
		for ( const item of doc.data.data ) {
			if ( typeof item === 'string' || Array.isArray( item ) ) {
				const key = ( Array.isArray( item ) ? item[ 1 ] : [] ).map( ( hash: string ) => {
					// The store holds annotation models, their data is the element
					const annotation = store.value( hash ).element;
					const target = annotation.attributes || {};
					return `${ annotation.type }=${ target.normalizedTitle || target.title || target.href || '' }`;
				} ).join( ',' );
				if ( key !== annotations ) {
					out.push( `{${ key }}` );
					annotations = key;
				}
				out.push( Array.isArray( item ) ? item[ 0 ] : item );
				continue;
			}
			if ( annotations ) {
				out.push( '{}' );
				annotations = '';
			}
			if ( item.type.startsWith( '/' ) ) {
				out.push( `</${ item.type.slice( 1 ) }>` );
				continue;
			}
			const a = item.attributes || {};
			const attributes = [ 'style', 'level', 'resource', 'width', 'height' ]
				.filter( ( name ) => a[ name ] !== undefined )
				.map( ( name ) => ` ${ name }=${ a[ name ] }` );
			if ( a.mw ) {
				attributes.push( ` mw=${ JSON.stringify( a.mw ) }` );
			}
			out.push( `<${ item.type }${ attributes.join( '' ) }>` );
		}
		return out.join( '' );
	} );
}

/**
 * Wait until all editors have the same document
 *
 * @param editors
 * @return Structure of the document
 */
async function expectSameDocument( editors: Editor[] ): Promise<string> {
	await Promise.all( editors.map( waitUntilConfirmed ) );
	let structure = '';
	await expect.poll( async () => {
		const structures = await Promise.all( editors.map( documentStructure ) );
		structure = structures[ 0 ];
		const different = editors.filter( ( e, i ) => structures[ i ] !== structure );
		return different.length ?
			`${ editors[ 0 ].user }: ${ structure }\n` +
				different.map( ( e ) => `${ e.user }: ${ structures[ editors.indexOf( e ) ] }` ).join( '\n' ) :
			'same';
	}, { timeout: 90000, intervals: [ 1000 ] } ).toBe( 'same' );
	return structure;
}

/** What the document model of the editor contains, for the checks at the end */
interface Content {
	/** The top-level blocks in order: text of paragraphs and headings, type of others */
	outline: string[];
	headings: string[];
	links: string[][];
	list: string[];
	table: string[][];
	notes: string[];
	images: { resource: string; width: number }[];
}

async function content( editor: Editor ): Promise<Content> {
	return editor.page.evaluate( () => {
		const doc = ( window as any ).ve.init.target.getSurface().getModel().getDocument();
		const text = ( node: any ): string => doc.data.getText( false, node.getRange() );
		const result: Content = { outline: [], headings: [], links: [], list: [], table: [], notes: [], images: [] };
		for ( const node of doc.getDocumentNode().getChildren() ) {
			const type = node.getType();
			if ( type === 'paragraph' ) {
				// Empty paragraphs are left over from pressing Enter before inserting blocks
				if ( node.getLength() ) {
					result.outline.push( text( node ) );
				}
			} else if ( type === 'mwHeading' ) {
				result.outline.push( `h${ node.getAttribute( 'level' ) } ${ text( node ) }` );
			} else if ( type !== 'internalList' ) {
				result.outline.push( `[${ type.replace( /\/.*/, '' ) }]` );
			}
		}
		const visit = ( node: any, depth: number ): void => {
			const type = node.getType();
			if ( type === 'mwHeading' ) {
				result.headings.push( `h${ node.getAttribute( 'level' ) } ${ text( node ) }` );
			} else if ( type === 'listItem' ) {
				result.list.push( '  '.repeat( depth ) + text( node.getChildren()[ 0 ] ) );
			} else if ( type === 'tableRow' ) {
				result.table.push( node.getChildren().map( text ) );
			} else if ( type.startsWith( 'contentDroplet/' ) ) {
				const params = node.getAttribute( 'mw' ).parts[ 0 ].template.params;
				result.notes.push( `${ params.boxtype.wt }: ${ params.text.wt }` );
			} else if ( type === 'mwInlineImage' || type === 'mwBlockImage' ) {
				result.images.push( { resource: node.getAttribute( 'resource' ), width: node.getAttribute( 'width' ) } );
			}
			// The items of a list in a list item are one level deeper
			for ( const child of node.getChildren?.() || [] ) {
				visit( child, type === 'listItem' ? depth + 1 : depth );
			}
		};
		visit( doc.getDocumentNode(), 0 );
		// Linked texts with the page they link to
		let run: string[] | null = null;
		for ( const item of doc.data.data ) {
			const hashes = Array.isArray( item ) ? item[ 1 ] : [];
			const link = hashes.map( ( hash: string ) => doc.getStore().value( hash ).element )
				.find( ( a: any ) => a.type === 'link/mwInternal' );
			const target = link ? link.attributes.normalizedTitle || link.attributes.title : null;
			if ( target && run && run[ 1 ] === target ) {
				run[ 0 ] += item[ 0 ];
			} else if ( target ) {
				run = [ item[ 0 ], target ];
				result.links.push( run );
			} else {
				run = null;
			}
		}
		return result;
	} );
}

test.describe( 'CollabPads long session', () => {
	// Fail early when something hangs, the others keep typing until then
	test.use( { actionTimeout: 30000, navigationTimeout: 60000 } );
	let editors: Editor[] = [];
	/** Also the editors that were closed, for their errors */
	let everyone: Editor[] = [];

	test.afterEach( async () => {
		await Promise.all( editors.map( ( e ) => e.context.close() ) );
		editors = [];
		everyone = [];
		saveRecordings();
	} );

	test( '12 users edit rich content together for minutes, join late, drop out and come back', async ( { browser } ) => {
		const users = getUsers();
		test.skip( users.length < USERS, `needs ${ USERS } users in E2E_USERS, has ${ users.length }` );
		test.setTimeout( 15 * 60 * 1000 );
		const title = uniqueTitle( 'CollabPads E2E long session' );
		const join = async ( user: string ): Promise<Editor> => {
			const editor = await openEditor( browser, user, title, true, LATENCY_MS );
			editors.push( editor );
			everyone.push( editor );
			return editor;
		};
		const leave = async ( editor: Editor ): Promise<void> => {
			editors.splice( editors.indexOf( editor ), 1 );
			await editor.context.close();
		};
		const [ u1, u2, u3, u4, u5, u6, u7, u8, u9, u10, u11, u12 ] = users;

		// The first user starts the session with a heading and a paragraph for every topic
		const owner = await startEmptySession( browser, u1, title, LATENCY_MS );
		editors.push( owner );
		everyone.push( owner );
		await typeText( owner, 'Long session', 10 );
		await formatAs( owner.page, 'heading2' );
		await owner.page.keyboard.press( 'End' );
		await owner.page.keyboard.press( 'Enter' );
		const labels = [ TYPING + DOOMED + ' end.', EMOJIS, LINKS, LIST, TABLE, DROPLET, IMAGE, LOG_1, LOG_2, SECTION ];
		for ( const [ i, label ] of labels.entries() ) {
			await typeText( owner, label, 10 );
			if ( i < labels.length - 1 ) {
				await owner.page.keyboard.press( 'Enter' );
			}
		}
		await waitUntilConfirmed( owner );

		// Five users join and add content, while another one keeps typing
		const early = await Promise.all( [ u2, u3, u4, u5, u6 ].map( join ) );
		const [ e2, e3, e4, e5, e6 ] = early;
		let firstRoundDone = false;
		const [ log1 ] = await Promise.all( [
			( async () => {
				await putCursor( e6, LOG_1 );
				return typeUntil( e6, 'log', () => firstRoundDone );
			} )(),
			Promise.all( [
				( async () => {
					// A table with a header row and three rows
					await putCursor( owner, TABLE );
					await owner.page.keyboard.press( 'Enter' );
					await insertMenu( owner.page, 'insertTable' );
					const dialog = owner.page.getByRole( 'dialog', { name: 'Table' } );
					await dialog.getByRole( 'spinbutton', { name: 'Number of rows' } ).fill( '3' );
					await dialog.getByRole( 'spinbutton', { name: 'Number of columns' } ).fill( '3' );
					await dialog.getByRole( 'button', { name: 'Insert' } ).click();
					const cells = [ [ 'Name', 'Status', 'Mood' ], [ 'Row A' ], [ 'Row B' ], [ 'Row C' ] ];
					for ( const [ row, texts ] of cells.entries() ) {
						for ( const [ col, text ] of texts.entries() ) {
							await editCell( owner.page, tableRows( owner.page ).nth( row ).locator( 'td, th' ).nth( col ) );
							await typeText( owner, text );
						}
					}
				} )(),
				( async () => {
					// A nested list
					await putCursor( e2, LIST );
					await e2.page.keyboard.press( 'Enter' );
					await toolbar( e2.page ).getByRole( 'button', { name: 'Structure' } ).click();
					await e2.page.locator( '.oo-ui-tool-name-bullet .oo-ui-tool-link' ).click();
					for ( const step of [ 'Fruits', 'Enter', 'Tab', 'Apple', 'Enter', 'Banana 🍌', 'Enter', 'Shift+Tab',
						'Vegetables', 'Enter', 'Tab', 'Carrot' ] ) {
						if ( /^(Enter|Tab|Shift\+Tab)$/.test( step ) ) {
							await e2.page.keyboard.press( step );
						} else {
							await typeText( e2, step );
						}
					}
				} )(),
				( async () => {
					await putCursor( e3, EMOJIS );
					await typeText( e3, ' 😀 🎉 👍🏽 👨‍👩‍👧 ❤️ 🇩🇪' );
				} )(),
				( async () => {
					// A link to a page, chosen from the suggestions
					await putCursor( e4, LINKS );
					await typeText( e4, ' see Main Page' );
					for ( let i = 0; i < 'Main Page'.length; i++ ) {
						await e4.page.keyboard.press( 'Shift+ArrowLeft' );
					}
					// Other users' changes must not move the selection
					await expect.poll( () => e4.page.evaluate( () => {
						const model = ( window as any ).ve.init.target.getSurface().getModel();
						const range = model.getSelection().getCoveringRange();
						return range ? model.getDocument().data.getText( false, range ) : null;
					} ), 'selected text' ).toBe( 'Main Page' );
					await e4.page.keyboard.press( 'Control+k' );
					const dialog = e4.page.getByRole( 'dialog', { name: 'Add a link' } );
					await dialog.getByRole( 'combobox' ).fill( 'Main Page' );
					await e4.page.getByRole( 'option', { name: /^Main Page \(Main\)/ } ).first().click();
					if ( await dialog.isVisible() ) {
						await dialog.getByRole( 'button', { name: 'Done' } ).click();
					}
					await expect( dialog ).toBeHidden();
				} )(),
				( async () => {
					// A heading with a paragraph below
					await putCursor( e5, SECTION );
					await e5.page.keyboard.press( 'Enter' );
					await typeText( e5, 'Written by User5' );
					await formatAs( e5.page, 'heading3' );
					await e5.page.keyboard.press( 'End' );
					await e5.page.keyboard.press( 'Enter' );
					await typeText( e5, UNDER_HEADING );
				} )(),
			] ).finally( () => {
				firstRoundDone = true;
			} ),
		] );
		await expectSameDocument( editors );

		// The others join now, after these changes
		const late = await Promise.all( [ u7, u8, u9, u10, u11, u12 ].map( join ) );
		const [ e7, e8, e9, e10, e11, e12 ] = late;
		await expectSameDocument( editors );

		// Everybody edits at the same time
		const concurrentStart = Date.now();
		const deadline = concurrentStart + CONCURRENT_SECONDS * 1000;
		let othersDone = false;
		let failed = false;
		const stopTyping = (): boolean => failed || ( othersDone && Date.now() >= deadline );
		const typedNextToDeletion = ' typed by User6 next to a deletion';
		const underHeading = [ ' typed online,', ' typed offline,', ' typed after the reconnect' ];
		const imageName = `CollabPads E2E ${ Date.now() }`;
		let rejoined: Editor | undefined;
		const tasks = [
			( async () => {
				// One user deletes the words right next to where another one types
				await Promise.all( [
					putCursor( e6, TYPING, TYPING.length ),
					putCursorBeforeEnd( e7, TYPING, ' end.'.length ),
				] );
				await Promise.all( [
					typeText( e6, typedNextToDeletion, 100 ),
					( async () => {
						for ( let i = 0; i < DOOMED.length; i++ ) {
							await e7.page.keyboard.press( 'Backspace', { delay: 20 } );
							await e7.page.waitForTimeout( 80 );
						}
					} )(),
				] );
			} )(),
			( async () => {
				// The table changes its structure: a new column, a row less, a new row
				await tableLineTool( e8.page, tableRows( e8.page ).first().locator( 'th, td' ).filter( { hasText: /^Mood$/ } ), 'col', 'Insert after' );
				await editCell( e8.page, tableRows( e8.page ).first().locator( 'th, td' ).nth( 3 ) );
				await typeText( e8, 'Added by User8' );
				await tableLineTool( e8.page, tableRow( e8.page, 'Row C' ).locator( 'td, th' ).first(), 'row', 'Delete row' );
				await tableLineTool( e8.page, tableRow( e8.page, 'Row B' ).locator( 'td, th' ).first(), 'row', 'Insert below' );
				await editCell( e8.page, tableRow( e8.page, 'Row B' ).locator( 'xpath=following-sibling::tr[1]' ).locator( 'td, th' ).first() );
				await typeText( e8, 'Row B2' );
			} )(),
			( async () => {
				// Meanwhile, the content of the table changes too
				await editCell( owner.page, tableRow( owner.page, 'Row A' ).locator( 'td, th' ).nth( 1 ) );
				await typeText( owner, '✓ done' );
				await editCell( owner.page, tableRow( owner.page, 'Row B' ).locator( 'td, th' ).nth( 2 ) );
				await typeText( owner, '🙂' );
			} )(),
			( async () => {
				// Two users change the nested list at the same time
				await putCursor( e9, 'Banana 🍌' );
				for ( const step of [ 'Enter', 'Cherry', 'Enter', 'Tab', 'Morello' ] ) {
					if ( /^(Enter|Tab)$/.test( step ) ) {
						await e9.page.keyboard.press( step );
					} else {
						await typeText( e9, step );
					}
				}
			} )(),
			( async () => {
				await putCursor( e2, 'Carrot' );
				await typeText( e2, ' and more' );
				await e2.page.keyboard.press( 'Enter' );
				await typeText( e2, 'Potato' );
			} )(),
			( async () => {
				// A note from BlueSpice ContentDroplets
				await putCursor( e10, DROPLET );
				await toolbar( e10.page ).getByRole( 'button', { name: 'Add content droplets' } ).click();
				const dialog = e10.page.getByRole( 'dialog', { name: 'Content droplets' } );
				await dialog.getByRole( 'searchbox' ).fill( 'Note' );
				await dialog.getByRole( 'group' ).filter( { hasText: /^Note/ } ).click();
				await dialog.getByRole( 'button', { name: 'Insert' } ).click();
				const inspector = e10.page.getByRole( 'dialog', { name: 'Note' } );
				await inspector.getByRole( 'textbox', { name: 'Text' } ).fill( 'Note by User10' );
				await inspector.getByRole( 'button', { name: 'Insert' } ).click();
				await expect( inspector ).toBeHidden();
			} )(),
			( async () => {
				// An image: uploaded, embedded and made smaller
				await putCursor( e11, IMAGE );
				await insertMenu( e11.page, 'media' );
				const dialog = e11.page.getByRole( 'dialog', { name: 'Media settings' } );
				// The dialog shows the search once it is ready, and focuses the search box
				await expect( dialog.getByRole( 'searchbox', { name: 'Search for media' } ) ).toBeFocused();
				const file = dialog.locator( 'input[type=file]' );
				await expect( async () => {
					await dialog.getByRole( 'tab', { name: 'Upload' } ).click();
					await expect( file ).toBeAttached( { timeout: 2000 } );
					await file.setInputFiles( {
						name: `${ imageName }.png`, mimeType: 'image/png',
						buffer: gradientPng( IMAGE_WIDTH, 160, imageName ),
					}, { timeout: 2000 } );
					await expect( dialog.getByRole( 'button', { name: 'Upload' } ) ).toBeEnabled( { timeout: 2000 } );
				} ).toPass( { timeout: 30000 } );
				await dialog.getByRole( 'button', { name: 'Upload' } ).click();
				await dialog.getByRole( 'textbox', { name: /^Description/ } ).fill( 'Test image of the CollabPads E2E tests' );
				await dialog.getByRole( 'button', { name: 'Save' } ).click();
				await dialog.locator( '.oo-ui-processDialog-actions-primary' ).getByRole( 'button', { name: 'Insert' } ).click();
				await expect( dialog ).toBeHidden();
				// The new image is selected: drag the corner to make it smaller
				const handle = e11.page.locator( '.ve-ce-resizableNode-seHandle' );
				await expect( async () => {
					if ( !await handle.isVisible() ) {
						await e11.page.locator( '.ve-ce-surface .ve-ce-mwInlineImageNode, .ve-ce-surface .ve-ce-mwBlockImageNode' )
							.first().click( { force: true } );
					}
					const box = await handle.boundingBox( { timeout: 2000 } );
					expect( box ).not.toBeNull();
					await e11.page.mouse.move( box!.x + box!.width / 2, box!.y + box!.height / 2 );
					await e11.page.mouse.down();
					await e11.page.mouse.move( box!.x - IMAGE_WIDTH / 2, box!.y - 50, { steps: 10 } );
					await e11.page.mouse.up();
					const width = await e11.page.evaluate( () => {
						const doc = ( window as any ).ve.init.target.getSurface().getModel().getDocument();
						const image = doc.data.data.find( ( item: any ) => item?.type === 'mwInlineImage' || item?.type === 'mwBlockImage' );
						return image?.attributes.width;
					} );
					expect( width ).toBeLessThan( IMAGE_WIDTH );
				} ).toPass( { timeout: 30000 } );
			} )(),
			( async () => {
				// A user adds to a paragraph with a link and leaves for good
				await putCursor( e12, LINKS );
				await typeText( e12, ' and 🚀 from User12' );
				await waitUntilConfirmed( e12 );
				await leave( e12 );
			} )(),
			( async () => {
				// A user closes the browser and comes back after a while
				await leave( e3 );
				await new Promise( ( resolve ) => {
					setTimeout( resolve, 10000 );
				} );
				rejoined = await join( u3 );
				await putCursor( rejoined, EMOJIS );
				await typeText( rejoined, ' 🐧 back again' );
			} )(),
			( async () => {
				// A user loses the connection while typing, and the client reconnects
				await putCursor( e5, UNDER_HEADING );
				await typeText( e5, underHeading[ 0 ] );
				await e5.page.evaluate( () => {
					( window as any ).ve.init.target.getSurface().getModel().synchronizer.socket.io.engine.close();
				} );
				await expect( e5.page.locator( '#mw-notification-area' ).getByText( 'The connection to the collaboration server was lost' ) ).toBeVisible();
				await typeText( e5, underHeading[ 1 ] );
				await expect( e5.page.locator( '#mw-notification-area' ).getByText( 'The connection to the collaboration server was restored.' ) ).toBeVisible();
				await typeText( e5, underHeading[ 2 ] );
			} )(),
		];
		const all = Promise.all( tasks ).then( () => {
			othersDone = true;
		}, ( e ) => {
			failed = true;
			throw e;
		} );
		// One user keeps typing until the others are done and the time is up
		const [ , log2 ] = await Promise.all( [
			all,
			( async () => {
				await putCursor( e4, LOG_2 );
				return typeUntil( e4, 'word', stopTyping );
			} )(),
		] );
		expect( Date.now() - concurrentStart ).toBeGreaterThanOrEqual( CONCURRENT_SECONDS * 1000 );

		// The user who left comes back and gets the same document as everybody else
		await join( u12 );
		expect( editors ).toHaveLength( USERS );
		const structure = await expectSameDocument( editors );

		const result = await content( owner );
		expect( result.headings, structure ).toEqual( [ 'h2 Long session', 'h3 Written by User5' ] );
		// Everything is where its author put it
		expect( result.outline, structure ).toEqual( [
			'h2 Long session',
			`${ TYPING }${ typedNextToDeletion } end.`,
			`${ EMOJIS } 😀 🎉 👍🏽 👨‍👩‍👧 ❤️ 🇩🇪 🐧 back again`,
			`${ LINKS } see Main Page and 🚀 from User12`,
			LIST,
			'[list]',
			TABLE,
			'[mwTable]',
			DROPLET,
			'[contentDroplet]',
			IMAGE,
			`${ LOG_1 }${ log1 }`,
			`${ LOG_2 }${ log2 }`,
			SECTION,
			'h3 Written by User5',
			`${ UNDER_HEADING }${ underHeading.join( '' ) }`,
		] );
		expect( result.links, structure ).toEqual( [ [ 'Main Page', 'Main Page' ] ] );
		expect( result.list, structure ).toEqual( [
			'Fruits', '  Apple', '  Banana 🍌', '  Cherry', '    Morello', 'Vegetables', '  Carrot and more', '  Potato',
		] );
		expect( result.table, structure ).toEqual( [
			[ 'Name', 'Status', 'Mood', 'Added by User8' ],
			[ 'Row A', '✓ done', '', '' ],
			[ 'Row B', '', '🙂', '' ],
			[ 'Row B2', '', '', '' ],
		] );
		expect( result.notes, structure ).toEqual( [ 'note: Note by User10' ] );
		expect( result.images, structure ).toHaveLength( 1 );
		expect( result.images[ 0 ].resource, structure ).toContain( imageName );
		expect( result.images[ 0 ].width, structure ).toBeLessThan( IMAGE_WIDTH );
		expect( rejoined ).toBeDefined();
		expectNoSyncErrors( everyone );
	} );
} );
