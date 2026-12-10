<?php

namespace MediaWiki\Extension\CollabPads;

use MediaWiki\User\ActorNormalization;
use MediaWiki\User\UserIdentity;
use MWCryptRand;
use Wikimedia\Rdbms\IDatabase;
use Wikimedia\Rdbms\ILoadBalancer;

class CollabPadAccessTokenDAO {

	/**
	 * @var int
	 */
	public const TOKEN_LENGTH = 32;

	/**
	 * @var string
	 */
	private $table = 'collabpad_acl_token';

	/**
	 * @var ILoadBalancer
	 */
	private $lb;

	/**
	 * @var ActorNormalization
	 */
	private $actorNormalization;

	/**
	 * @param ILoadBalancer $lb
	 * @param ActorNormalization $actorNormalization
	 */
	public function __construct( ILoadBalancer $lb, ActorNormalization $actorNormalization ) {
		$this->lb = $lb;
		$this->actorNormalization = $actorNormalization;
	}

	/**
	 * Generates and saves to DB CollabPad "access token" connected with specified user and specified title
	 *
	 * @param UserIdentity $user
	 * @param string $titlePrefixedDbKey
	 * @return string Generated token
	 */
	public function create( UserIdentity $user, string $titlePrefixedDbKey ): string {
		$token = MWCryptRand::generateHex( self::TOKEN_LENGTH );

		$dbw = $this->lb->getConnection( DB_PRIMARY );
		$dbw->insert(
			$this->table,
			[
				'cat_user_id' => $user->getId(),
				'cat_actor' => $user->isRegistered() ? $this->actorNormalization->acquireActorId( $user, $dbw ) : 0,
				'cat_prefixed_page_title' => $titlePrefixedDbKey,
				'cat_token' => $token,
			],
			__METHOD__
		);

		return $token;
	}

	/**
	 * Get the unused token of the user for the title, or create one
	 *
	 * There may be a token that was created but never used, for example if the
	 * user left the page before connecting to the session.
	 *
	 * @param UserIdentity $user
	 * @param string $titlePrefixedDbKey
	 * @return string
	 */
	public function getOrCreate( UserIdentity $user, string $titlePrefixedDbKey ): string {
		return $this->get( $user, $titlePrefixedDbKey ) ?: $this->create( $user, $titlePrefixedDbKey );
	}

	/**
	 * Gets "access token" in case if it already exists in DB
	 *
	 * @param UserIdentity $user
	 * @param string $titlePrefixedDbKey
	 * @return string Token already existing in DB, or empty string if there is no token
	 */
	public function get( UserIdentity $user, string $titlePrefixedDbKey ): string {
		// Use primary here just to make sure that we'll avoid bugs because of "replica lag"
		$dbw = $this->lb->getConnection( DB_PRIMARY );

		$token = $dbw->selectField(
			$this->table,
			'cat_token',
			$this->getUserConds( $user, $dbw ) + [
				'cat_prefixed_page_title' => $titlePrefixedDbKey,
			],
			__METHOD__
		);

		// Return just empty string if no token was found, to match method return type
		if ( $token === false ) {
			$token = '';
		}

		return $token;
	}

	/**
	 * @param string $token
	 * @param string $titlePrefixedDbKey
	 * @return UserIdentity|null User associated with specified token,
	 * 		<tt>null</tt> if there is no user associated with that token.
	 */
	public function recognizeUser( string $token, string $titlePrefixedDbKey ): ?UserIdentity {
		// We have to use primary DB here for reading,
		// because this code may be executed in short time after creating the token.
		// Otherwise, we may have troubles because of "replica lag"
		$dbw = $this->lb->getConnection( DB_PRIMARY );

		$row = $dbw->newSelectQueryBuilder()
			->select( [ 'cat_actor', 'actor_user', 'actor_name' ] )
			->from( $this->table )
			->join( 'actor', null, 'actor_id = cat_actor' )
			->where( [
				'cat_token' => $token,
				'cat_prefixed_page_title' => $titlePrefixedDbKey,
			] )
			->caller( __METHOD__ )
			->fetchRow();
		if ( !$row ) {
			return null;
		}

		return $this->actorNormalization->newActorFromRowFields(
			$row->actor_user, $row->actor_name, $row->cat_actor
		);
	}

	/**
	 * @param UserIdentity $user
	 * @param string $titlePrefixedDbKey
	 */
	public function dropToken( UserIdentity $user, string $titlePrefixedDbKey ): void {
		$dbw = $this->lb->getConnection( DB_PRIMARY );
		$dbw->delete(
			$this->table,
			$this->getUserConds( $user, $dbw ) + [
				'cat_prefixed_page_title' => $titlePrefixedDbKey,
			],
			__METHOD__
		);
	}

	/**
	 * @param UserIdentity $user
	 * @param IDatabase $db
	 * @return array
	 */
	private function getUserConds( UserIdentity $user, IDatabase $db ): array {
		if ( !$user->isRegistered() ) {
			// Anonymous tokens are stored without actor
			return [ 'cat_user_id' => 0, 'cat_actor' => 0 ];
		}
		// Users without an actor cannot have tokens; -1 never matches
		return [ 'cat_actor' => $this->actorNormalization->findActorId( $user, $db ) ?? -1 ];
	}
}
