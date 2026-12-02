<?php

namespace MediaWiki\Extension\CollabPads\Api\Rest;

use Wikimedia\ParamValidator\ParamValidator;

class GetSessionHandler extends CollabSessionHandlerBase {

	/** @inheritDoc */
	public function run() {
		$params = $this->getValidatedParams();
		$pageNamespace = $params['pageNamespace'];
		$pageTitle = $this->unmaskPageTitle( $params['pageTitle'] );

		return $this->collabSessionManager->getSessionByName( $pageNamespace, $pageTitle );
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
