<?php

namespace MediaWiki\Extension\CollabPads\Api\Rest;

use MediaWiki\Context\RequestContext;
use MediaWiki\Rest\Response;

class SetSessionHandler extends CollabSessionHandlerBase {

	/**
	 * @return Response
	 */
	public function run() {
		$this->requireNamedUser();
		$request = $this->getRequest();
		$user = RequestContext::getMain()->getUser();

		$args = json_decode( $request->getBody()->getContents(), true );

		if ( !is_array( $args ) ) {
			return $this->getResponseFactory()->createJson( [
				'success' => false,
				'error' => 'Invalid JSON body'
			] );
		}

		if ( !isset( $args['pageTitle'] ) || !isset( $args['pageNamespace'] ) ) {
			return $this->getResponseFactory()->createJson( [
				'success' => false,
				'error' => 'Missing required parameters'
			] );
		}

		$pageNamespace = (int)$args['pageNamespace'];
		$pageName = str_replace( " ", "_", $args['pageTitle'] );
		$session = $this->collabSessionManager->getSession( $pageNamespace, $pageName );

		if ( !empty( $session['sessionId'] ) ) {
			$sessionParticipants = unserialize( $session[ 'participants' ] );
			$sessionParticipants[] = $user->getName();
			$sessionParticipants = array_unique( $sessionParticipants );
			$this->collabSessionManager->setParticipants( $sessionParticipants, $session[ 'sessionId' ] );
		} else {
			$this->collabSessionManager->insertSession(
				$pageNamespace,
				$pageName,
				$user->getName(),
				[ $user->getName() ]
			);
		}

		$output = [
			'success' => true,
			'processId' => $request,
		];

		return $this->getResponseFactory()->createJson( $output );
	}
}
