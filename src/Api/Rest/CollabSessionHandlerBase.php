<?php

namespace MediaWiki\Extension\CollabPads\Api\Rest;

use MediaWiki\Extension\CollabPads\CollabSessionManager;
use MediaWiki\Rest\HttpException;
use MediaWiki\Rest\SimpleHandler;

class CollabSessionHandlerBase extends SimpleHandler {

	/**
	 * @var CollabSessionManager
	 */
	protected $collabSessionManager = null;

	/**
	 * @param CollabSessionManager $collabSessionManager
	 */
	public function __construct( CollabSessionManager $collabSessionManager ) {
		$this->collabSessionManager = $collabSessionManager;
	}

	/**
	 * Collaborative editing needs a user account, see docs/adr/006
	 *
	 * @throws HttpException For anonymous users and temporary accounts
	 */
	protected function requireNamedUser(): void {
		if ( !$this->getAuthority()->isNamed() ) {
			throw new HttpException( 'Collaborative editing needs a user account', 403 );
		}
	}

	/**
	 * @param string $pageTitle
	 * @return string
	 */
	protected function unmaskPageTitle( $pageTitle ) {
		$pageTitle = str_replace( '|', '/', $pageTitle );
		return $pageTitle;
	}
}
