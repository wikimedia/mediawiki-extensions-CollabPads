<?php

namespace MediaWiki\Extension\CollabPads\Tests\Api\Rest;

use MediaWiki\Extension\CollabPads\Api\Rest\AccessUserHandler;
use MediaWiki\Extension\CollabPads\Api\Rest\DeleteSessionHandler;
use MediaWiki\Extension\CollabPads\Api\Rest\SessionRecordRevisionParticipants;
use MediaWiki\Extension\CollabPads\Api\Rest\SetSessionHandler;
use MediaWiki\Extension\CollabPads\CollabRevisionManager;
use MediaWiki\Extension\CollabPads\CollabSessionManager;
use MediaWiki\Permissions\PermissionManager;
use MediaWiki\Rest\HttpException;
use MediaWiki\Rest\RequestData;
use MediaWiki\Revision\RevisionLookup;
use MediaWiki\Tests\Rest\Handler\HandlerTestTrait;
use MediaWiki\Tests\Unit\Permissions\MockAuthorityTrait;
use MediaWiki\User\ActorNormalization;
use MediaWikiIntegrationTestCase;
use Wikimedia\Rdbms\IDatabase;
use Wikimedia\Rdbms\ILoadBalancer;
use Wikimedia\Rdbms\SelectQueryBuilder;

/**
 * Collaborative editing needs a user account (docs/adr/006)
 *
 * @covers \MediaWiki\Extension\CollabPads\Api\Rest\AccessUserHandler
 * @covers \MediaWiki\Extension\CollabPads\Api\Rest\CollabSessionHandlerBase
 * @covers \MediaWiki\Extension\CollabPads\Api\Rest\SetSessionHandler
 * @covers \MediaWiki\Extension\CollabPads\Api\Rest\DeleteSessionHandler
 * @covers \MediaWiki\Extension\CollabPads\Api\Rest\SessionRecordRevisionParticipants
 */
class AnonymousAccessTest extends MediaWikiIntegrationTestCase {
	use HandlerTestTrait;
	use MockAuthorityTrait;

	public function testAclCheckDeniesAnonymousUsersWhoMayEdit(): void {
		$queryBuilder = $this->createMock( SelectQueryBuilder::class );
		$queryBuilder->method( 'select' )->willReturnSelf();
		$queryBuilder->method( 'from' )->willReturnSelf();
		$queryBuilder->method( 'join' )->willReturnSelf();
		$queryBuilder->method( 'where' )->willReturnSelf();
		$queryBuilder->method( 'caller' )->willReturnSelf();
		$queryBuilder->method( 'fetchRow' )->willReturn( false );
		$db = $this->createMock( IDatabase::class );
		$db->method( 'newSelectQueryBuilder' )->willReturn( $queryBuilder );
		$lb = $this->createMock( ILoadBalancer::class );
		$lb->method( 'getConnection' )->willReturn( $db );

		// Anonymous users may read and edit, but must still be denied.
		$permissionManager = $this->createMock( PermissionManager::class );
		$permissionManager->method( 'userCan' )->willReturn( true );
		$handler = new AccessUserHandler(
			$permissionManager,
			$this->getServiceContainer()->getUserFactory(),
			$lb,
			$this->createNoOpMock( ActorNormalization::class )
		);
		// An unknown token resolves to an anonymous user
		$response = $this->executeHandler( $handler, new RequestData( [
			'pathParams' => [ 'pageTitle' => 'CollabPads_test', 'token' => 'not-a-token' ],
		] ) );
		$data = json_decode( (string)$response->getBody(), true );
		$this->assertFalse( $data['access'] );
	}

	public static function provideSessionWriteRoutes(): array {
		$path = [ 'pageNamespace' => '0', 'pageTitle' => 'CollabPads_test' ];
		return [
			'create' => [ 'newSetSessionHandler', [], '{"pageNamespace":0,"pageTitle":"CollabPads test"}' ],
			'delete' => [ 'newDeleteSessionHandler', $path, '' ],
			'participants' => [ 'newParticipantsHandler', $path + [ 'revisionId' => '1' ], '["Alice"]' ],
		];
	}

	/**
	 * @dataProvider provideSessionWriteRoutes
	 */
	public function testSessionWriteRoutesDenyUsersWithoutAccount(
		string $factory, array $pathParams, string $body
	): void {
		foreach ( [ $this->mockAnonUltimateAuthority(), $this->mockTempUltimateAuthority() ] as $authority ) {
			try {
				$this->executeHandler( $this->$factory(), new RequestData( [
					'method' => $body === '' ? 'GET' : 'POST',
					'pathParams' => $pathParams,
					'headers' => $body === '' ? [] : [ 'Content-Type' => 'application/json' ],
					'bodyContents' => $body,
				] ), [], [], [], [], $authority );
				$this->fail( 'Expected an HttpException' );
			} catch ( HttpException $e ) {
				$this->assertSame( 403, $e->getCode() );
			}
		}
	}

	private function newSetSessionHandler(): SetSessionHandler {
		return new SetSessionHandler( $this->createNoOpMock( CollabSessionManager::class ) );
	}

	private function newDeleteSessionHandler(): DeleteSessionHandler {
		return new DeleteSessionHandler( $this->createNoOpMock( CollabSessionManager::class ) );
	}

	private function newParticipantsHandler(): SessionRecordRevisionParticipants {
		return new SessionRecordRevisionParticipants(
			$this->createNoOpMock( CollabSessionManager::class ),
			$this->createNoOpMock( CollabRevisionManager::class ),
			$this->createNoOpMock( RevisionLookup::class ),
			$this->createNoOpMock( ActorNormalization::class ),
			$this->createNoOpMock( ILoadBalancer::class )
		);
	}
}
