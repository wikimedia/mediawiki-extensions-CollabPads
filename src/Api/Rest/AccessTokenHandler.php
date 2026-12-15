<?php

namespace MediaWiki\Extension\CollabPads\Api\Rest;

use MediaWiki\Extension\CollabPads\CollabPadAccessTokenDAO;
use MediaWiki\Rest\HttpException;
use MediaWiki\Rest\Response;
use MediaWiki\Rest\SimpleHandler;
use MediaWiki\Rest\TokenAwareHandlerTrait;
use MediaWiki\Title\TitleFactory;
use MediaWiki\User\ActorNormalization;
use Wikimedia\ParamValidator\ParamValidator;
use Wikimedia\Rdbms\ILoadBalancer;

/**
 * POST /collabpads/accesstoken/{pageTitle}
 *
 * Issues a one-time access token for the collaboration backend, so that the
 * client can reconnect after a lost connection without reloading the page.
 * The backend consumes the token with the "acl" route.
 */
class AccessTokenHandler extends SimpleHandler {
	use TokenAwareHandlerTrait;

	/** @var TitleFactory */
	private TitleFactory $titleFactory;

	/** @var CollabPadAccessTokenDAO */
	private CollabPadAccessTokenDAO $accessTokenDAO;

	/**
	 * @param TitleFactory $titleFactory
	 * @param ILoadBalancer $lb
	 * @param ActorNormalization $actorNormalization
	 * @param CollabPadAccessTokenDAO|null $accessTokenDAO For tests
	 */
	public function __construct(
		TitleFactory $titleFactory, ILoadBalancer $lb, ActorNormalization $actorNormalization,
		?CollabPadAccessTokenDAO $accessTokenDAO = null
	) {
		$this->titleFactory = $titleFactory;
		$this->accessTokenDAO = $accessTokenDAO ?? new CollabPadAccessTokenDAO( $lb, $actorNormalization );
	}

	/**
	 * @return Response
	 * @throws HttpException
	 */
	public function run(): Response {
		// Not strictly needed, as the token is only readable by the same origin, but cheap
		$this->validateToken( true );

		$title = $this->titleFactory->newFromText(
			str_replace( '|', '/', $this->getValidatedParams()['pageTitle'] )
		);
		if ( !$title || !$title->canExist() ) {
			throw new HttpException( 'Invalid page title', 400 );
		}
		$authority = $this->getAuthority();
		if ( !$authority->isNamed() ) {
			// Anonymous users and temporary accounts, see docs/adr/006
			throw new HttpException( 'Collaborative editing needs a user account', 403 );
		}
		if ( !$authority->definitelyCan( 'read', $title ) || !$authority->definitelyCan( 'edit', $title ) ) {
			throw new HttpException( 'Permission denied', 403 );
		}

		$token = $this->accessTokenDAO->getOrCreate( $authority->getUser(), $title->getPrefixedDBkey() );
		$response = $this->getResponseFactory()->createJson( [ 'token' => $token ] );
		$response->setHeader( 'Cache-Control', 'no-store' );
		return $response;
	}

	/**
	 * @inheritDoc
	 */
	public function getParamSettings() {
		return [
			'pageTitle' => [
				static::PARAM_SOURCE => 'path',
				ParamValidator::PARAM_REQUIRED => true,
				ParamValidator::PARAM_TYPE => 'string',
			],
		];
	}

	/**
	 * @inheritDoc
	 */
	public function getBodyParamSettings(): array {
		return $this->getTokenParamDefinition();
	}

	/**
	 * @inheritDoc
	 */
	public function needsWriteAccess() {
		return true;
	}
}
