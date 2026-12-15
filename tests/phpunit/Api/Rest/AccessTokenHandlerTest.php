<?php

namespace MediaWiki\Extension\CollabPads\Tests\Api\Rest;

use MediaWiki\Extension\CollabPads\Api\Rest\AccessTokenHandler;
use MediaWiki\Extension\CollabPads\CollabPadAccessTokenDAO;
use MediaWiki\Permissions\Authority;
use MediaWiki\Rest\HttpException;
use MediaWiki\Rest\RequestData;
use MediaWiki\Tests\Rest\Handler\HandlerTestTrait;
use MediaWiki\Tests\Unit\Permissions\MockAuthorityTrait;
use MediaWiki\User\ActorNormalization;
use MediaWiki\User\UserIdentity;
use MediaWikiIntegrationTestCase;
use Wikimedia\Rdbms\ILoadBalancer;

/**
 * @covers \MediaWiki\Extension\CollabPads\Api\Rest\AccessTokenHandler
 */
class AccessTokenHandlerTest extends MediaWikiIntegrationTestCase {
	use HandlerTestTrait;
	use MockAuthorityTrait;

	/** @var string[] title => token, as stored by the mocked DAO */
	private array $tokens = [];

	/** @var array[] arguments of the DAO calls */
	private array $daoCalls = [];

	private function newHandler(): AccessTokenHandler {
		$dao = $this->createMock( CollabPadAccessTokenDAO::class );
		$dao->method( 'getOrCreate' )->willReturnCallback( function ( UserIdentity $user, string $title ) {
			$this->daoCalls[] = [ $user->getId(), $title ];
			$this->tokens[$title] ??= bin2hex( random_bytes( 16 ) );
			return $this->tokens[$title];
		} );
		$services = $this->getServiceContainer();
		return new AccessTokenHandler(
			$services->getTitleFactory(), $this->createNoOpMock( ILoadBalancer::class ),
			$this->createNoOpMock( ActorNormalization::class ), $dao
		);
	}

	private function newRequest( string $pageTitle ): RequestData {
		return new RequestData( [
			'method' => 'POST',
			'pathParams' => [ 'pageTitle' => $pageTitle ],
			'headers' => [ 'Content-Type' => 'application/json' ],
			'bodyContents' => json_encode( [ 'token' => '+\\' ] ),
		] );
	}

	private function executeForException( string $pageTitle, Authority $authority ): HttpException {
		try {
			$this->executeHandler(
				$this->newHandler(), $this->newRequest( $pageTitle ), [], [], [], [], $authority
			);
		} catch ( HttpException $e ) {
			return $e;
		}
		$this->fail( 'Expected an HttpException' );
	}

	public function testIssuesTokenForEditors(): void {
		$authority = $this->mockRegisteredUltimateAuthority();
		$response = $this->executeHandler(
			$this->newHandler(), $this->newRequest( 'CollabPads|Sub page' ), [], [], [], [], $authority
		);
		$this->assertSame( 200, $response->getStatusCode() );
		$this->assertSame( 'no-store', $response->getHeaderLine( 'Cache-Control' ) );
		$data = json_decode( (string)$response->getBody(), true );
		$this->assertSame( $this->tokens['CollabPads/Sub_page'], $data['token'] );
		// "|" in the path stands for "/" in the title
		$this->assertSame( [ [ $authority->getUser()->getId(), 'CollabPads/Sub_page' ] ], $this->daoCalls );
	}

	public function testDeniesUsersWithoutEditRight(): void {
		$authority = $this->mockRegisteredAuthorityWithoutPermissions( [ 'edit' ] );
		$e = $this->executeForException( 'CollabPads test', $authority );
		$this->assertSame( 403, $e->getCode() );
		$this->assertSame( [], $this->daoCalls );
	}

	public static function provideAuthoritiesWithoutUserAccount(): array {
		return [
			'anonymous' => [ 'mockAnonUltimateAuthority' ],
			'temporary account' => [ 'mockTempUltimateAuthority' ],
		];
	}

	/**
	 * @dataProvider provideAuthoritiesWithoutUserAccount
	 */
	public function testDeniesUsersWithoutAccount( string $mockAuthority ): void {
		// Even with all rights
		$e = $this->executeForException( 'CollabPads test', $this->$mockAuthority() );
		$this->assertSame( 403, $e->getCode() );
		$this->assertSame( [], $this->daoCalls );
	}

	public function testRejectsInvalidTitles(): void {
		$e = $this->executeForException( 'Special:', $this->mockRegisteredUltimateAuthority() );
		$this->assertSame( 400, $e->getCode() );
		$e = $this->executeForException( 'Special:Version', $this->mockRegisteredUltimateAuthority() );
		$this->assertSame( 400, $e->getCode() );
		$this->assertSame( [], $this->daoCalls );
	}
}
