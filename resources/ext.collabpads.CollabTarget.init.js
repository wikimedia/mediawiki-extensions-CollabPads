/* eslint-disable no-jquery/no-global-selector */

( async function ( mw, $ ) {
	$( '#mw-content-text' ).empty();

	const selectFirstContentOffset = function ( surface, view ) {
		if (
			!surface.getSelection().isNull() ||
			OO.ui.contains( view.$attachedRootNode[ 0 ], view.nativeSelection.anchorNode, true )
		) {
			// The user already placed the cursor
			return;
		}
		const firstOffset = surface.getDocument().data.getNearestContentOffset(
			surface.getAttachedRoot().getOffset(),
			1
		);
		if ( firstOffset !== -1 ) {
			// Found a content offset
			surface.setLinearSelection( new ve.Range( firstOffset ) );
		} else {
			// Document is full of structural nodes, just give up
			surface.setNullSelection();
		}
	};

	/**
	 * VisualEditor notices that the surface got focus only a moment after it
	 * did (ve.ce.Surface#onFocusChange is debounced), and ignores keys until
	 * then. While the browser is busy, e.g. with changes from other users,
	 * keys typed right after a click into the surface can come in that moment.
	 * They change the page without the model knowing, and later text lands
	 * in the wrong place. So check the focus at once when a key comes in.
	 *
	 * Read the cursor position first, as the delayed mouse handler does
	 * (ve.ce.Surface#afterDocumentMouseDown). Otherwise VisualEditor takes
	 * the focus as coming from the keyboard and puts the cursor at the start
	 * of the document.
	 *
	 * @param {ve.ce.Surface} view
	 */
	const noticeFocusBeforeKeys = function ( view ) {
		view.$attachedRootNode[ 0 ].addEventListener( 'keydown', () => {
			if ( !view.isFocused() ) {
				view.surfaceObserver.pollOnce();
				view.onFocusChange();
			}
		}, true );
	};

	/**
	 * VisualEditor reads the cursor position a moment after a click
	 * (ve.ce.Surface#afterDocumentMouseDown). A change from another user that
	 * comes in before redraws the old cursor, and the click is lost. While the
	 * browser is busy, e.g. at start-up, that happens often. So read what the
	 * user did in the document before a change from another user is applied.
	 *
	 * @param {ve.ce.Surface} view
	 */
	const takeInInputBeforeRemoteChange = function ( view ) {
		if ( OO.ui.contains( view.$attachedRootNode[ 0 ], view.nativeSelection.anchorNode, true ) ) {
			view.surfaceObserver.pollOnce();
		}
	};

	/**
	 * Hide the warning of BlueSpiceSaferEdit that the page is being edited in
	 * "Edit together" mode, which invites to join: the user is in that session now
	 */
	const hideSaferEditWarning = function () {
		$( '[data-mwstake-alert-id="bs-saferedit-warning"]' ).hide();
	};

	try {
		const conf = mw.config.get( 'wgVisualEditorConfig' );
		const uri = require( './backendServiceURL.json' ).backendServiceURL;
		const pluginModules = require( './pluginModules.json' );

		const modules = [ OO.ui.isMobile() ? 'ext.CollabPads.collabTarget.mobile' : 'ext.CollabPads.collabTarget.desktop' ]
		// Add modules from $wgVisualEditorPluginModules
			.concat( conf.pluginModules.filter( mw.loader.getState ) )
			.concat( pluginModules );

		await mw.loader.using( modules );

		const pageExists = mw.config.get( 'wgArticleId' ) !== 0;
		const importTitle = mw.Title.newFromText( mw.config.get( 'wgPageName' ) );
		const username = mw.user.getName();
		const accessToken = mw.config.get( 'wgCollabPadsUserAccessToken' );

		// Fetch real name
		const apiResponse = await new mw.Api().get( {
			action: 'query',
			meta: 'userinfo',
			uiprop: 'realname',
			format: 'json'
		} );

		const realName = ( apiResponse.query && apiResponse.query.userinfo && apiResponse.query.userinfo.realname ) || '';
		const preloadModules = [ ...conf.preloadModules, 'ext.visualEditor.targetLoader' ];

		await mw.loader.using( preloadModules );
		await mw.libs.ve.targetLoader.loadModules( 'visual' );

		const target = ve.init.mw.targetFactory.create( 'collab', importTitle, uri, { importTitle } );

		$( 'body' ).addClass( 've-activated ve-active' );
		$( '#content' ).prepend( target.$element );
		target.transformPage();
		$( '#firstHeading' ).addClass( 've-init-mw-desktopArticleTarget-uneditableContent' );

		// Add a dummy surface while the doc is loading
		const dummySurface = target.addSurface( ve.dm.converter.getModelFromDom( ve.createDocumentFromHtml( '' ) ) );
		dummySurface.setReadOnly( true );

		// TODO: Create the correct model surface type (ve.ui.Surface#createModel)
		const surfaceModel = new ve.dm.Surface( ve.dm.converter.getModelFromDom( ve.createDocumentFromHtml( '' ) ) );
		const makeDocumentId = ( token ) => `${ mw.config.get( 'wgScriptPath' ) }|${ token }|${ importTitle }`;
		surfaceModel.createSynchronizer( makeDocumentId( accessToken ), {
			server: uri,
			defaultName: username,
			realName: realName,
			// A one-time access token for reconnecting after the connection was lost
			renewDocumentId: async () => {
				const response = await fetch(
					mw.util.wikiScript( 'rest' ) + '/collabpads/accesstoken/' +
						encodeURIComponent( importTitle.getPrefixedDb().replace( /\//g, '|' ) ),
					{
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify( { token: mw.user.tokens.get( 'csrfToken' ) } )
					}
				);
				if ( !response.ok ) {
					throw new Error( 'Could not get an access token: HTTP ' + response.status );
				}
				return makeDocumentId( ( await response.json() ).token );
			}
		} );

		dummySurface.createProgress( Promise.resolve(), ve.msg( 'visualeditor-rebase-client-connecting' ), true );

		surfaceModel.synchronizer.once( 'initDoc', async ( error ) => {
			// Wait until surfaces are cleared before adding new ones
			setTimeout( async () => {
				target.clearSurfaces();
				const surfaceView = target.addSurface( surfaceModel ).getView();
				noticeFocusBeforeKeys( surfaceView );
				surfaceModel.synchronizer.on( 'beforeNewChange', () => {
					takeInInputBeforeRemoteChange( surfaceView );
				} );

				if ( error ) {
					OO.ui.alert(
						$( '<p>' ).append(
							ve.htmlMsg( 'visualeditor-rebase-corrupted-document-error', $( '<pre>' ).text( error.stack ) )
						),
						{ title: ve.msg( 'visualeditor-rebase-corrupted-document-title' ), size: 'large' }
					);
					return;
				}
				hideSaferEditWarning();

				try {
					target.once( 'surfaceReady', async () => {
						try {
							await handleInitialisation( target, surfaceModel, pageExists, importTitle );
							selectFirstContentOffset( surfaceModel, surfaceView );
						} catch ( e ) {
							mw.log.error( e );
							surfaceModel.synchronizer.initFailed();
						}
					} );
				} catch ( err ) {
					throw new Error( err );
				}
			} );
		} );
	} catch ( e ) {
		mw.log.warn( `VisualEditor failed to load: ${ e }` );
	}

	async function handleInitialisation( target, surfaceModel, pageExists, importTitle ) {
		if ( pageExists && !surfaceModel.getDocument().getCompleteHistoryLength() ) {
			const response = await mw.libs.ve.targetLoader.requestParsoidData( importTitle.toString(), { targetName: 'collabpad' } );
			const data = response.visualeditor;

			if ( data && data.content ) {
				const doc = target.constructor.static.parseDocument( data.content );
				const dmDoc = target.constructor.static.createModelFromDom( doc );
				// Without selecting the inserted content (noAutoSelect): otherwise all of it
				// stays selected, as selectFirstContentOffset() keeps a selection the user made
				const fragment = surfaceModel.getLinearFragment( new ve.Range( 0, 2 ), true );
				fragment.insertDocument( dmDoc );
			} else {
				throw new Error( `No content for ${ importTitle }` );
			}
		}
	}
}( mediaWiki, jQuery ) );
