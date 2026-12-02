<?php

namespace MediaWiki\Extension\CollabPads\Api\Rest;

use MediaWiki\Extension\CollabPads\CollabSessionManager;
use Wikimedia\ParamValidator\ParamValidator;

class GetSessionExistsHandler extends CollabSessionHandlerBase {

	/**
	 * @param CollabSessionManager $collabSessionManager
	 */
	public function __construct( CollabSessionManager $collabSessionManager ) {
		parent::__construct( $collabSessionManager );
	}

	/** @inheritDoc */
	public function run() {
		$params = $this->getValidatedParams();
		$pageNamespace = $params['pageNamespace'];
		$pageTitle = $this->unmaskPageTitle( $params['pageTitle'] );

		$sessionPermissions = $this->collabSessionManager->getSessionExistsByName( $pageNamespace, $pageTitle );
		if ( !$sessionPermissions ) {
			return $this->getResponseFactory()->createJson( [ 'session_exist' => false ] );
		}

		$output = [ 'session_exist' => true ];

		return $this->getResponseFactory()->createJson( $output );
	}

	/** @inheritDoc */
	public function getParamSettings() {
		return [
			'pageNamespace' => [
				static::PARAM_SOURCE => 'path',
				ParamValidator::PARAM_REQUIRED => true,
				ParamValidator::PARAM_TYPE => 'integer'
			],
			'pageTitle' => [
				static::PARAM_SOURCE => 'path',
				ParamValidator::PARAM_REQUIRED => true,
				ParamValidator::PARAM_TYPE => 'string'
			]
		];
	}

}
