/*!
 * VisualEditor DataModel SurfaceSynchronizer class.
 *
 * @copyright 2011-2020 VisualEditor Team and others; see http://ve.mit-license.org
 */
/* global io */

/**
 * DataModel surface synchronizer.
 *
 * @class
 * @mixes OO.EventEmitter
 * @mixes ve.dm.RebaseClient
 *
 * @constructor
 * @param {ve.dm.Surface} surface Surface model to synchronize
 * @param {string} documentId Document ID
 * @param {Object} [config] Configuration options
 * @cfg {string} [server] IO server
 * @cfg {string} [defaultName] Default username
 * @cfg {Function} [renewDocumentId] Returns a promise of a new document ID (with a new
 *  one-time access token), used to reconnect after the connection was lost. Without it,
 *  the user is asked to reload the page.
 */
ve.dm.SurfaceSynchronizer = function VeDmSurfaceSynchronizer( surface, documentId, config ) {
	config = config || {};

	// Mixin constructors
	OO.EventEmitter.call( this );
	ve.dm.RebaseClient.call( this );

	// Properties
	this.surface = surface;
	this.doc = surface.documentModel;
	this.store = this.doc.getStore();
	// The history in the server's order: the committed changes, then the local changes
	// rebased onto them. The document's own history stays in the order in which changes
	// were applied, which is what fragments, undo etc. follow (see RebaseClient#acceptChange).
	this.serverHistory = new ve.dm.Change();
	// Length of the document's history that is in serverHistory, or applied by the synchronizer
	this.docHistoryLength = 0;
	this.authors = {};
	this.authorsSinceLastSave = [];
	this.authorSelections = {};
	this.documentId = documentId;

	this.silentSessionEnd = false;

	// Whether the document has been initialized
	this.initialized = false;
	// Whether we are currently synchronizing the model
	this.applying = false;
	this.token = null;
	this.serverId = null;
	this.loadSessionKey();
	this.paused = false;
	this.disconnectedOnPageHide = false;
	this.server = config.server;
	this.renewDocumentId = config.renewDocumentId || null;
	// Whether the socket is connected and the document synchronized
	this.synchronized = false;
	// Whether we closed the connection on purpose (no reconnect)
	this.closing = false;
	// Whether the client was found out of sync (no reconnect)
	this.outOfSync = false;
	this.reconnectAttempts = 0;
	this.reconnectTimer = null;

	this.openSocket();

	// Browsers may freeze the page (e.g. back/forward cache) without closing the
	// WebSocket, so the server keeps treating this author as connected and rejects
	// a quick rejoin with "alreadyLoggedIn". Disconnect explicitly when leaving.
	this.onPageHideHandler = this.onPageHide.bind( this );
	this.onPageShowHandler = this.onPageShow.bind( this );
	window.addEventListener( 'pagehide', this.onPageHideHandler );
	window.addEventListener( 'pageshow', this.onPageShowHandler );

	this.authorData = ve.init.platform.sessionStorage.getObject( 've-collab-author' );
	if ( this.authorData ) {
		if ( config.realName !== undefined ) {
			// Cached realName may be stale
			this.authorData.realName = config.realName;
		}
		this.changeAuthor( this.authorData );
	} else if ( config.defaultName ) {
		this.changeAuthor( {
			name: config.defaultName,
			realName: config.realName
		} );
	}

	// Events
	this.surface.connect( this, {
		history: 'onSurfaceHistory',
		select: 'onSurfaceSelect'
	} );

	this.submitChangeThrottled = ve.debounce(
		ve.throttle( this.submitChange.bind( this ), 250 ), 0
	);
};

/* Inheritance */

OO.mixinClass( ve.dm.SurfaceSynchronizer, OO.EventEmitter );
OO.mixinClass( ve.dm.SurfaceSynchronizer, ve.dm.RebaseClient );

/* Static methods */

/**
 * Deserialize a change from the server, with the right author for every transaction
 *
 * ve.dm.Change.static.deserialize gives every transaction without an "authorId" key the
 * author of the transaction before it. But serialized transactions have their author under
 * "a", so in a change of several authors, like the history in initDoc, transactions got the
 * author of the transaction before them. Here, a transaction keeps its own author. Only one
 * without (text that continues the transaction before it) gets the author before it, as
 * ve.dm.Change#serialize intends.
 *
 * @param {Object} data Serialized change
 * @param {boolean} [unsafe] Keep store values serialized, see ve.dm.Change.static.unsafeDeserialize
 * @return {ve.dm.Change}
 */
ve.dm.SurfaceSynchronizer.static.deserializeChange = function ( data, unsafe ) {
	const change = unsafe ?
		ve.dm.Change.static.unsafeDeserialize( data ) :
		ve.dm.Change.static.deserialize( data );
	change.transactions.forEach( ( tx, i ) => {
		const serialized = data.transactions[ i ];
		if ( ve.isPlainObject( serialized ) && serialized.a !== undefined ) {
			tx.authorId = serialized.a;
		} else if ( i > 0 ) {
			tx.authorId = change.transactions[ i - 1 ].authorId;
		}
	} );
	return change;
};

/* Events */

/**
 * @event authorSelect
 * @param {number} authorId The author whose selection has changed
 */

/**
 * @event authorChange
 * @param {number} authorId The author whose data has changed
 */

/**
 * @event wrongDoc
 */

/**
 * @event initDoc
 * @param {Error} Error if there was a problem initializing the document
 */

/**
 * @event disconnect
 */

/**
 * A change from another user is about to be applied
 *
 * @event beforeNewChange
 */

/**
 * @event pause
 * The synchronizer is paused or resumes
 */

/* Methods */

/**
 * Open the connection to the server
 *
 * Socket.IO's own reconnection is disabled: the one-time access token in the
 * document ID is used up, so every connection needs a new one (see #reconnect).
 */
ve.dm.SurfaceSynchronizer.prototype.openSocket = function () {
	const pathParts = this.server.split( '/' );
	const uri = pathParts[ 2 ];
	const path = '/' + pathParts.slice( 3 ).join( '/' );
	const options = {
		path: path,
		query: {
			docName: this.documentId,
			authorId: this.getAuthorId() || '',
			token: this.token || ''
		},
		transports: [ 'websocket' ],
		reconnection: false,
		forceNew: true
	};
	this.socket = io( uri, options );
	this.socket.on( 'registered', this.onRegistered.bind( this ) );
	this.socket.on( 'initDoc', this.onInitDoc.bind( this ) );
	this.socket.on( 'newChange', this.onNewChange.bind( this ) );
	this.socket.on( 'authorChange', this.onAuthorChange.bind( this ) );
	this.socket.on( 'authorDisconnect', this.onAuthorDisconnect.bind( this ) );
	this.socket.on( 'alreadyLoggedIn', this.alreadyLogedIn.bind( this ) );
	this.socket.on( 'saveRevision', this.onSaveRevision.bind( this ) );
	this.socket.on( 'deleteSession', this.onDeleteSession.bind( this ) );
	this.socket.on( 'disconnect', this.onDisconnect.bind( this ) );
	// A failed connection attempt (server down, access denied) does not emit "disconnect"
	this.socket.on( 'connect_error', this.onDisconnect.bind( this, 'connect error' ) );
	this.socket.on( 'connect_timeout', this.onDisconnect.bind( this, 'connect timeout' ) );
};

/**
 * Close the connection on purpose, without reconnecting
 */
ve.dm.SurfaceSynchronizer.prototype.closeSocket = function () {
	this.closing = true;
	clearTimeout( this.reconnectTimer );
	this.socket.disconnect();
};

/**
 * Destroy the synchronizer
 */
ve.dm.SurfaceSynchronizer.prototype.destroy = function () {
	window.removeEventListener( 'pagehide', this.onPageHideHandler );
	window.removeEventListener( 'pageshow', this.onPageShowHandler );
	this.closeSocket();
	this.doc.disconnect( this );
	this.surface.disconnect( this );
	this.initialized = false;
};

/**
 * Disconnect from the server when the page is unloaded or frozen
 */
ve.dm.SurfaceSynchronizer.prototype.onPageHide = function () {
	this.disconnectedOnPageHide = this.socket.connected;
	this.closeSocket();
};

/**
 * Rejoin the session when the page is restored from the back/forward cache
 *
 * @param {PageTransitionEvent} e
 */
ve.dm.SurfaceSynchronizer.prototype.onPageShow = function ( e ) {
	if ( e.persisted && this.disconnectedOnPageHide ) {
		// The local document state is stale; reload to get a clean session
		window.location.reload();
	}
};

/**
 * Pause sending/receiving changes
 */
ve.dm.SurfaceSynchronizer.prototype.pauseChanges = function () {
	if ( this.paused ) {
		return;
	}
	this.paused = true;
	this.queuedChanges = [];
	this.emit( 'pause' );
};

/**
 * Resume sending/receiving changes
 */
ve.dm.SurfaceSynchronizer.prototype.resumeChanges = function () {
	let i;
	if ( !this.paused ) {
		return;
	}
	this.applying = true;
	try {
		// Don't cache length, as it's not inconceivable acceptChange could
		// cause another change to arrive in some weird setup
		for ( i = 0; i < this.queuedChanges.length; i++ ) {
			this.acceptChange( this.queuedChanges[ i ] );
		}
	} finally {
		this.applying = false;
	}
	this.paused = false;
	// Schedule submission of unsent local changes, if any
	this.submitChangeThrottled();
	this.emit( 'pause' );
};

/**
 * @inheritdoc
 */
ve.dm.SurfaceSynchronizer.prototype.getChangeSince = function ( start, toSubmit ) {
	this.updateServerHistory();
	const change = this.serverHistory.mostRecent( start );
	change.selections = {};
	const selection = this.surface.getSelection();
	if ( !selection.equals( this.lastSubmittedSelection ) ) {
		change.selections[ this.getAuthorId() ] = selection;
		if ( toSubmit ) {
			this.lastSubmittedSelection = selection;
		}
	}
	return change;
};

/**
 * @inheritdoc
 */
ve.dm.SurfaceSynchronizer.prototype.submitChange = function () {
	// Prevent submission before initialization is complete and while disconnected:
	// unsent changes are submitted after reconnecting
	if ( !this.initialized || !this.synchronized ) {
		return;
	}
	// Parent method
	ve.dm.RebaseClient.prototype.submitChange.apply( this, arguments );
};

/**
 * @inheritdoc
 */
ve.dm.SurfaceSynchronizer.prototype.sendChange = function ( backtrack, change ) {
	/*
	 * serializedChange = change.serialize(true);
	 *
	 * It's an essential part of the implementation for troubleshooting problems
	 * related to the ve.dm.Change and issues with stores and transactions
	 */
	this.socket.emit( 'submitChange', {
		backtrack: this.backtrack,
		change: change
	} );
};

/**
 * @inheritdoc
 */
ve.dm.SurfaceSynchronizer.prototype.applyChange = function ( change ) {
	let authorId;
	// Author selections are superseded by change.selections, so no need to translate them
	for ( authorId in change.selections ) {
		authorId = +authorId;
		delete this.authorSelections[ authorId ];
	}

	try {
		this.applyToDocument( change );
	} catch ( e ) {
		console.error( e ); // eslint-disable-line no-console
		// The dialog offers to save or discard; do not also show the out-of-sync dialog
		this.outOfSync = true;
		this.closeSocket();
		this.invalidChange();
		throw new Error( 'Invalid change' );
	}

	// HACK: After applyTo(), the selections are wrong and applying them could crash.
	// The only reason this doesn't happen is because
	// everything that tries to do that uses setTimeout().
	// Translate the selections that aren't going to be overwritten by change.selections
	try {
		this.applyNewSelections( this.authorSelections, change );
		// Apply the overwrites from change.selections
		this.applyNewSelections( change.selections );
	} catch ( e ) {
		console.error( e ); // eslint-disable-line no-console
		// Ignore - we will see how this affects usage in real life
	}
};

/**
 * @inheritdoc
 */
ve.dm.SurfaceSynchronizer.prototype.unapplyChange = function ( change ) {
	this.updateServerHistory();
	if ( change.start + change.getLength() !== this.serverHistory.getLength() ) {
		throw new Error( 'Change ends at ' + ( change.start + change.getLength() ) +
			', but history at ' + this.serverHistory.getLength() );
	}
	change.transactions.slice().reverse().forEach( ( tx ) => {
		this.surface.change( tx.reversed() );
	} );
	// Not local changes to submit
	this.docHistoryLength = this.doc.getCompleteHistoryLength();
	this.removeFromHistory( change );
	// Translate all selections for what we just unapplied
	// HACK: After unapplying, the selections are wrong and applying them could crash.
	// The only reason this doesn't happen is because
	// everything that tries to do that uses setTimeout().
	this.applyNewSelections( this.authorSelections, change.reversed() );
};

/**
 * @inheritdoc
 */
ve.dm.SurfaceSynchronizer.prototype.addToHistory = function ( change ) {
	this.serverHistory.push( change );
};

/**
 * @inheritdoc
 */
ve.dm.SurfaceSynchronizer.prototype.removeFromHistory = function ( change ) {
	const history = this.serverHistory;
	const length = history.getLength() - change.getLength();
	if ( change.start !== length ) {
		throw new Error( 'Change ends at ' + ( change.start + change.getLength() ) +
			', but history at ' + history.getLength() );
	}
	history.transactions.length = length;
	history.storeLengthAtTransaction.length = length;
	history.store.truncate( length > 0 ? history.storeLengthAtTransaction[ length - 1 ] : 0 );
};

/**
 * Add the local changes made to the document since the last call to the server history
 *
 * They follow the changes the synchronizer applied, so they fit onto the end of the server
 * history, which leads to the same document.
 */
ve.dm.SurfaceSynchronizer.prototype.updateServerHistory = function () {
	const docLength = this.doc.getCompleteHistoryLength();
	if ( docLength === this.docHistoryLength ) {
		return;
	}
	const transactions = this.doc.getCompleteHistorySince( this.docHistoryLength );
	// The values the server does not know yet. A value that a rejected change took with it
	// is sent again, even if the document's store got it before.
	// eslint-disable-next-line es-x/no-set-prototype-difference -- ve.dm.HashValueStore#difference
	const newValues = this.store.difference( this.serverHistory.store );
	this.serverHistory.push( new ve.dm.Change(
		this.serverHistory.getLength(),
		transactions,
		transactions.map( ( tx, i ) => i === 0 ? newValues : new ve.dm.HashValueStore() ),
		{}
	) );
	this.docHistoryLength = docLength;
};

/**
 * Apply a change to the document, as changes by other users
 *
 * Like ve.dm.Change#applyTo, but for a document whose history is not the server history.
 *
 * @param {ve.dm.Change} change
 */
ve.dm.SurfaceSynchronizer.prototype.applyToDocument = function ( change ) {
	this.updateServerHistory();
	change.getStores().forEach( ( store ) => {
		this.store.merge( store );
	} );
	// Isolate other users' changes from ours with a breakpoint
	this.surface.breakpoint();
	change.transactions.forEach( ( tx ) => {
		this.surface.change( tx );
		// The transaction can be in the server history too, which must not mark it as applied
		tx.applied = false;
	} );
	this.surface.breakpoint();
	// Not local changes to submit
	this.docHistoryLength = this.doc.getCompleteHistoryLength();
};

/**
 * @inheritdoc
 */
ve.dm.SurfaceSynchronizer.prototype.logEvent = function ( event ) {
	if ( !this.initialized ) {
		// Do not log before initialization is complete; this prevents us from logging the entire
		// document history during initialization
		return;
	}
	this.socket.emit( 'logEvent', ve.extendObject( { sendTimestamp: Date.now() }, event ) );
};

/**
 * Respond to transactions happening on the document. Ignores transactions applied by
 * SurfaceSynchronizer itself.
 */
ve.dm.SurfaceSynchronizer.prototype.onSurfaceHistory = function () {
	if ( this.applying || !this.initialized || this.paused ) {
		// Ignore our own synchronization or initialization transactions
		return;
	}
	const change = this.getChangeSince( this.sentLength, true );
	const authorId = this.authorId;
	// HACK annotate transactions with authorship information
	// This relies on being able to access the transaction object by reference;
	// we should probably set the author deeper in dm.Surface or dm.Document instead.
	change.transactions.forEach( ( tx ) => {
		tx.authorId = authorId;
	} );
	// TODO deal with staged transactions somehow
	this.applyNewSelections( this.authorSelections, change );
	this.submitChangeThrottled();
	this.updateAuthorsSinceLastChange( change.transactions );
};

/**
 * Respond to selection changes.
 */
ve.dm.SurfaceSynchronizer.prototype.onSurfaceSelect = function () {
	if ( this.paused ) {
		return;
	}
	this.submitChangeThrottled();
};

/**
 * Translate incoming selections by change, then apply them and fire authorSelect
 *
 * @param {Object} newSelections Each author (key) maps to a new incoming ve.dm.Selection
 * @param {ve.dm.Change|ve.dm.Transaction} [changeOrTx] Object to translate over, if any
 * @fires authorSelect
 */
ve.dm.SurfaceSynchronizer.prototype.applyNewSelections = function ( newSelections, changeOrTx ) {
	let authorId;
	let translatedSelection;
	const change = changeOrTx instanceof ve.dm.Change ? changeOrTx : null;
	const tx = changeOrTx instanceof ve.dm.Transaction ? changeOrTx : null;
	for ( authorId in newSelections ) {
		authorId = +authorId;
		if ( authorId === this.authorId ) {
			continue;
		}
		if ( change ) {
			translatedSelection = newSelections[ authorId ].translateByChange( change, authorId );
		} else if ( tx ) {
			translatedSelection =
				newSelections[ authorId ].translateByTransactionWithAuthor( tx, authorId );
		} else {
			translatedSelection = newSelections[ authorId ];
		}
		if ( !translatedSelection.equals( this.authorSelections[ authorId ] ) ) {
			// This works correctly even if newSelections === this.authorSelections
			this.authorSelections[ authorId ] = translatedSelection;
			this.emit( 'authorSelect', authorId );
		}
	}
};

/**
 * Get author data object
 *
 * @param {number} [authorId] Author ID, defaults to current author
 * @return {Object} Author object, containing 'name' and 'color'
 */
ve.dm.SurfaceSynchronizer.prototype.getAuthorData = function ( authorId ) {
	if ( !authorId ) {
		authorId = this.getAuthorId();
	}
	// This is not very nice, as we are hotswapping the name and realName, but alternative is
	// Overriding ve.ce.SurfaceSynchronizer, so nope.
	// Needed because ve.ce.SurfaceSynchronizer#paintAuthor will use `name` for the label on the cursor
	const data = Object.assign( {}, this.authors[ authorId ] );
	data.name = data.realName || data.name;
	return data;
};

/**
 * Handles author data changes
 *
 * @param {Object} data The data object containing author information
 * @param {boolean} [init=false] - Indicates if the function is called from onInitDoc
 */
ve.dm.SurfaceSynchronizer.prototype.onAuthorChange = function ( data, init = false ) {
	const authorId = data.authorId;
	const authorData = data.authorData;
	const currentAuthorId = this.getAuthorId();

	// Notify when a new author joins
	if ( !init && !this.authors[ authorId ] ) {
		const name = authorData.realName ? authorData.realName : authorData.name;
		const msg = mw.msg( 'collabpads-author-join', name, authorData.name );
		mw.notify( msg, { type: 'warn' } );
	}

	this.authors[ authorId ] = authorData;
	this.emit( 'authorChange', authorId );

	if ( authorId === currentAuthorId ) {
		ve.init.platform.sessionStorage.setObject( 've-collab-author', authorData );
	}
};

ve.dm.SurfaceSynchronizer.prototype.changeAuthor = function ( data ) {
	this.socket.emit( 'changeAuthor', ve.extendObject( {}, this.getAuthorData( this.getAuthorId() ), data ) );
};

ve.dm.SurfaceSynchronizer.prototype.onAuthorDisconnect = function ( authorId ) {
	const author = this.authors[ authorId ];
	if ( author ) {
		const name = author.realName || author.name;
		mw.notify( mw.msg( 'collabpads-author-leave', name, author.name ), { type: 'warn' } );
	}
	delete this.authors[ authorId ];
	delete this.authorSelections[ authorId ];
	this.emit( 'authorDisconnect', authorId );
};

ve.dm.SurfaceSynchronizer.prototype.alreadyLogedIn = function () {
	this.closeSocket();
	const windowManager = new OO.ui.WindowManager();
	$( document.body ).append( windowManager.$element );
	const messageDialog = new OO.ui.MessageDialog();
	windowManager.addWindows( [ messageDialog ] );
	windowManager.openWindow( messageDialog, {
		title: mw.msg( 'collabpads-already-participating-title' ),
		message: mw.msg( 'collabpads-already-participating-message' ),
		actions: [
			{
				action: 'accept',
				label: mw.msg( 'collabpads-dialog-accept-button' ),
				flags: 'primary'
			}
		]
	} );

	// on closing redirect to view page
	const fullPageName = mw.config.get( 'wgPageName' );
	const pageUrl = `${ location.protocol }//${ location.host }${ location.pathname }?title=${ fullPageName }`;
	windowManager.on( 'closing', () => {
		window.location.href = pageUrl;
	} );
};

/**
 * Sends a notification when an author saves
 *
 * @param {number} authorId The Id of the author who saved
 */
ve.dm.SurfaceSynchronizer.prototype.onSaveRevision = function ( authorId ) {
	this.emit( 'saveRevision', authorId );
	this.clearAuthorsSinceLastChange();
	if ( this.authors[ authorId ] ) {
		const realName = this.authors[ authorId ].realName;
		const name = realName || this.authors[ authorId ].name;
		const msg = mw.msg( 'collabpads-author-save', name, this.authors[ authorId ].name );
		mw.notify( msg, { type: 'warn' } );
	}
};

/**
 * Respond to a "registered" event from the server
 *
 * @param {Object} data
 * @param {number} data.authorId The author ID allocated by the server
 * @param {string} data.token
 * @fires wrongDoc
 */
ve.dm.SurfaceSynchronizer.prototype.onRegistered = function ( data ) {
	if ( this.serverId && this.serverId !== data.serverId ) {
		this.closeSocket();
		this.emit( 'wrongDoc' );
		return;
	}
	this.serverId = data.serverId;
	this.setAuthorId( data.authorId );
	this.surface.setAuthorId( this.authorId );
	this.token = data.token;
	this.saveSessionKey();
};

ve.dm.SurfaceSynchronizer.prototype.saveSessionKey = function () {
	ve.init.platform.sessionStorage.setObject( 'visualeditor-session-key', {
		serverId: this.serverId,
		docName: this.documentId,
		authorId: this.getAuthorId(),
		token: this.token
	} );
};

ve.dm.SurfaceSynchronizer.prototype.loadSessionKey = function () {
	const data = ve.init.platform.sessionStorage.getObject( 'visualeditor-session-key' );
	if ( data && data.docName === this.documentId ) {
		this.serverId = data.serverId;
		this.setAuthorId( data.authorId );
		this.token = data.token;
	}
};

/**
 * Respond to an initDoc event from the server, catching us up on the prior history of the document.
 *
 * @param {Object} data
 * @param {Object} data.history Serialized change representing the server's history
 * @param {Object} data.authors Object mapping author IDs to author data objects (name/color)
 * @param {string[]} [data.contributors] Names of everyone who changed the document, including authors who left
 * @fires initDoc
 */
ve.dm.SurfaceSynchronizer.prototype.onInitDoc = function ( data ) {
	let authorId;
	if ( this.initialized ) {
		this.resynchronize( data );
		return;
	}
	for ( authorId in data.authors ) {
		this.onAuthorChange( {
			authorId: +authorId,
			authorData: data.authors[ authorId ]
		}, true
		);
	}
	try {
		const history = this.constructor.static.deserializeChange( data.history, true );
		this.acceptChange( history );
	} catch ( e ) {
		this.closeSocket();
		this.emit( 'initDoc', e );
		return;
	}
	this.emit( 'initDoc' );

	// After the init process is done, the history is added as a single change and can be undone.
	// Cleaning undoStack prevents this bug!
	this.surface.undoStack = [];

	// Mark ourselves as initialized and retry any prevented submissions
	this.initialized = true;
	this.synchronized = true;
	this.submitChangeThrottled();
	this.addAuthorsSinceLastSave( data.contributors || [] );
};

/**
 * Respond to a newChange event from the server, signalling a newly committed change
 *
 * If the commited change is by another author, then:
 * - Rebase uncommitted changes over the committed change
 * - If there is a rebase rejection, then apply its inverse to the document
 * - Apply the rebase-transposed committed change to the document
 * - Rewrite history to have the committed change followed by rebased uncommitted changes
 *
 * If the committed change is by the local author, then it is already applied to the document
 * and at the correct point in the history: just move the commit pointer.
 *
 * @param {Object} serializedChange Serialized ve.dm.Change that the server has applied
 * @fires beforeNewChange
 */
ve.dm.SurfaceSynchronizer.prototype.onNewChange = function ( serializedChange ) {
	const change = this.constructor.static.deserializeChange( serializedChange );
	if ( this.paused ) {
		this.queuedChanges.push( change );
		return;
	}
	// Before applying, so that input the view takes in now counts as local changes
	this.emit( 'beforeNewChange' );
	// Make sure we don't attempt to submit any of the transactions we commit while manipulating
	// the state of the document
	this.applying = true;
	try {
		this.acceptChange( change );
	} finally {
		this.applying = false;
	}
	// Schedule submission of unsent local changes, if any
	this.submitChangeThrottled();
	this.updateAuthorsSinceLastChange( change.transactions );
};

/**
 * Catch up after reconnecting: the server sends its whole history again
 *
 * The server may have accepted changes we did not hear about, including our own
 * submissions. They are accepted like "newChange" events, in runs of one author,
 * which also rebases our unconfirmed changes over them. The server has forgotten
 * our rebase state, so all unconfirmed changes are then submitted again.
 *
 * @param {Object} data initDoc data
 */
ve.dm.SurfaceSynchronizer.prototype.resynchronize = function ( data ) {
	let authorId;
	const history = this.constructor.static.deserializeChange( data.history, true );
	const serverLength = history.start + history.getLength();
	const committed = this.serverHistory.transactions;
	const lastCommitted = this.commitLength - 1;
	if (
		history.start !== 0 || serverLength < this.commitLength ||
		// Cheap check that this is still the same session
		( lastCommitted >= 0 && history.transactions[ lastCommitted ].authorId !== committed[ lastCommitted ].authorId )
	) {
		// The server lost changes we saw confirmed (e.g. it crashed before writing
		// them) or the session was replaced
		this.onOutOfSync( new Error( 'Server history does not match: ' + history.start + '-' + serverLength +
			' for ' + this.commitLength + ' confirmed transactions, author of the last one ' +
			( lastCommitted >= 0 && history.transactions[ lastCommitted ] ?
				history.transactions[ lastCommitted ].authorId + ' instead of ' + committed[ lastCommitted ].authorId :
				'not compared' ) ) );
		return;
	}

	this.authors = {};
	for ( authorId in data.authors ) {
		this.onAuthorChange( { authorId: +authorId, authorData: data.authors[ authorId ] }, true );
	}

	const missed = history.mostRecent( this.commitLength );
	const stores = missed.getStores();
	// Changes queued while paused are part of the missed changes. They are applied
	// now, even while paused, as resubmitting needs an up-to-date commit length.
	this.queuedChanges = [];
	this.applying = true;
	try {
		let runStart = 0;
		for ( let i = 1; i <= missed.transactions.length; i++ ) {
			const tx = missed.transactions[ i ];
			if ( i === missed.transactions.length || tx.authorId !== missed.transactions[ runStart ].authorId ) {
				this.acceptChange( new ve.dm.Change(
					missed.start + runStart,
					missed.transactions.slice( runStart, i ),
					stores.slice( runStart, i ),
					{}
				) );
				runStart = i;
			}
			if ( this.outOfSync ) {
				return;
			}
		}
	} finally {
		this.applying = false;
	}
	// Resubmit everything that is not confirmed
	this.sentLength = this.commitLength;
	this.backtrack = 0;
	this.lastSubmittedSelection = null;
	this.synchronized = true;
	this.reconnectAttempts = 0;
	mw.notify( mw.msg( 'collabpads-connection-restored' ), { tag: 'collabpads-connection', type: 'success' } );
	// Includes the authors of the missed changes
	this.addAuthorsSinceLastSave( data.contributors || [] );
	this.submitChangeThrottled();
};

/**
 * @param {string} reason Socket.IO's disconnect reason
 * @fires disconnect
 */
ve.dm.SurfaceSynchronizer.prototype.onDisconnect = function ( reason ) {
	const wasSynchronized = this.synchronized;
	this.synchronized = false;
	if ( this.closing || this.outOfSync || reason === 'io client disconnect' ) {
		this.emit( 'disconnect' );
		return;
	}
	if ( wasSynchronized ) {
		this.emit( 'disconnect' );
		mw.notify( mw.msg( 'collabpads-connection-lost' ), {
			tag: 'collabpads-connection', type: 'warn', autoHide: false
		} );
	}
	this.scheduleReconnect();
};

/**
 * Reconnect with exponential backoff (1 s, 2 s, 4 s, ... up to 30 s, with jitter)
 */
ve.dm.SurfaceSynchronizer.prototype.scheduleReconnect = function () {
	if ( this.reconnectTimer || this.closing ) {
		return;
	}
	if ( !this.renewDocumentId || this.reconnectAttempts >= 10 ) {
		this.showReloadDialog( mw.msg( 'collabpads-connection-failed' ) );
		return;
	}
	const delay = Math.min( 30000, 1000 * Math.pow( 2, this.reconnectAttempts ) ) * ( 0.75 + Math.random() / 2 );
	this.reconnectAttempts++;
	this.reconnectTimer = setTimeout( this.reconnect.bind( this ), delay );
};

/**
 * Get a new access token and connect again
 */
ve.dm.SurfaceSynchronizer.prototype.reconnect = function () {
	this.reconnectTimer = null;
	if ( this.closing ) {
		return;
	}
	Promise.resolve( this.renewDocumentId() ).then( ( documentId ) => {
		if ( this.closing ) {
			return;
		}
		this.documentId = documentId;
		this.socket.off();
		this.socket.disconnect();
		this.openSocket();
		// Other clients may have been told that this author left; announcing
		// ourselves again (sent once connected) makes the server tell them we are back
		this.changeAuthor( {} );
	} ).catch( () => {
		this.scheduleReconnect();
	} );
};

/**
 * @inheritdoc
 */
ve.dm.SurfaceSynchronizer.prototype.onOutOfSync = function ( error ) {
	console.error( error ); // eslint-disable-line no-console
	if ( this.outOfSync ) {
		return;
	}
	this.outOfSync = true;
	this.closeSocket();
	this.showReloadDialog( mw.msg( 'collabpads-out-of-sync' ) );
};

/**
 * Tell the user that editing can not continue, and reload
 *
 * @param {string} message
 */
ve.dm.SurfaceSynchronizer.prototype.showReloadDialog = function ( message ) {
	if ( this.reloadDialogShown ) {
		return;
	}
	this.reloadDialogShown = true;
	this.closeSocket();
	OO.ui.alert( message, {
		title: mw.msg( 'collabpads-out-of-sync-title' ),
		actions: [ { action: 'accept', label: mw.msg( 'collabpads-reload-button' ), flags: [ 'primary' ] } ]
	} ).then( () => {
		window.location.reload();
	} );
};

/**
 * Credit the authors of the given transactions
 *
 * @param {ve.dm.Transaction[]} transactions
 */
ve.dm.SurfaceSynchronizer.prototype.updateAuthorsSinceLastChange = function ( transactions ) {
	this.addAuthorsSinceLastSave( transactions
		.filter( ( tx ) => this.authors[ tx.authorId ] )
		.map( ( tx ) => this.authors[ tx.authorId ].name )
	);
};

/**
 * @param {string[]} names
 */
ve.dm.SurfaceSynchronizer.prototype.addAuthorsSinceLastSave = function ( names ) {
	for ( const name of names ) {
		if ( !this.authorsSinceLastSave.includes( name ) ) {
			this.authorsSinceLastSave.push( name );
		}
	}
};

ve.dm.SurfaceSynchronizer.prototype.getAuthorsSinceLastChange = function () {
	return this.authorsSinceLastSave;
};

ve.dm.SurfaceSynchronizer.prototype.clearAuthorsSinceLastChange = function () {
	this.authorsSinceLastSave = [];
};

ve.dm.SurfaceSynchronizer.prototype.invalidChange = function () {
	this.openDialog( new collabpad.ui.InvalidChangeDialog( this.surface ) );
};

ve.dm.SurfaceSynchronizer.prototype.initFailed = function () {
	const pageName = mw.config.get( 'wgTitle' );
	mw.loader.using( [ 'ext.collabpads.api' ] ).then( () => {
		const collabApi = new collabpads.api.Api();
		collabApi.deleteSession( mw.config.get( 'wgNamespaceNumber' ), pageName );
		this.silentSessionEnd = true;
		this.socket.emit( 'deleteSession' );
		this.openDialog( new collabpad.ui.InvalidInitializationDialog( this.surface ) );
	} );

};

ve.dm.SurfaceSynchronizer.prototype.openDialog = function ( dialog ) {
	const windowManager = new OO.ui.WindowManager();
	$( document.body ).append( windowManager.$element );
	windowManager.addWindows( [ dialog ] );
	windowManager.openWindow( dialog );
};

ve.dm.SurfaceSynchronizer.prototype.onDeleteSession = function () {
	this.closeSocket();
	if ( this.silentSessionEnd ) {
		return;
	}
	const windowManager = new OO.ui.WindowManager();
	$( document.body ).append( windowManager.$element );
	const sessionEndedDialog = new OO.ui.MessageDialog();
	windowManager.addWindows( [ sessionEndedDialog ] );
	windowManager.openWindow( sessionEndedDialog, {
		title: mw.msg( 'collabpads-session-ended-title' ),
		message: mw.msg( 'collabpads-session-ended-message' ),
		actions: [
			{
				action: 'accept',
				label: mw.msg( 'collabpads-dialog-accept-button' ),
				flags: 'primary'
			}
		]
	} );

	// on closing redirect to view page
	const fullPageName = mw.config.get( 'wgPageName' );
	const pageUrl = `${ location.protocol }//${ location.host }${ location.pathname }?title=${ fullPageName }`;
	windowManager.on( 'closing', () => {
		window.location.href = pageUrl;
	} );
};
