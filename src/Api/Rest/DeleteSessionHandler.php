<?php

namespace MediaWiki\Extension\CollabPads\Api\Rest;

use Wikimedia\ParamValidator\ParamValidator;

class DeleteSessionHandler extends CollabSessionHandlerBase {

	/** @inheritDoc */
	public function run() {
		$this->requireNamedUser();
		$params = $this->getValidatedParams();
		$pageNamespace = $params['pageNamespace'];
		$pageTitle = $this->unmaskPageTitle( $params['pageTitle'] );

		$this->collabSessionManager->deleteSession( $pageNamespace, $pageTitle );

		$output = [
			'success' => true,
			'processName' => "session delete",
		];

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
