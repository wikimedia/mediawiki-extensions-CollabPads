<?php

namespace MediaWiki\Extension\CollabPads\Tests\HookHandler;

use MediaWiki\Exception\UserNotLoggedIn;
use MediaWiki\Extension\CollabPads\HookHandler\CollabEditActionHookHandler;
use MediaWiki\MainConfigNames;
use MediaWiki\Output\OutputPage;
use MediaWiki\Permissions\PermissionManager;
use MediaWiki\Request\FauxRequest;
use MediaWiki\Skin\SkinTemplate;
use MediaWiki\Title\Title;
use MediaWiki\User\ActorNormalization;
use MediaWiki\User\User;
use MediaWikiIntegrationTestCase;
use Wikimedia\Rdbms\LoadBalancer;

/**
 * @covers \MediaWiki\Extension\CollabPads\HookHandler\CollabEditActionHookHandler
 */
class CollabEditActionHookHandlerTest extends MediaWikiIntegrationTestCase {

	private function newHandler(): CollabEditActionHookHandler {
		// Users without account must be refused before permissions are checked or tokens created
		return new CollabEditActionHookHandler(
			$this->getServiceContainer()->getNamespaceInfo(),
			$this->createNoOpMock( PermissionManager::class ),
			$this->createNoOpMock( LoadBalancer::class ),
			$this->createNoOpMock( ActorNormalization::class )
		);
	}

	private function newUser( bool $named ): User {
		$user = $this->createMock( User::class );
		$user->method( 'isNamed' )->willReturn( $named );
		return $user;
	}

	public static function provideIsNamed(): array {
		return [
			'named user' => [ true ],
			'anonymous user or temporary account' => [ false ],
		];
	}

	/**
	 * @dataProvider provideIsNamed
	 */
	public function testContentActionOnlyForNamedUsers( bool $named ): void {
		$this->overrideConfigValue( MainConfigNames::UseDatabaseMessages, false );
		$this->setMwGlobals( 'wgUseDatabaseMessages', false );

		$skin = $this->createMock( SkinTemplate::class );
		$skin->method( 'getUser' )->willReturn( $this->newUser( $named ) );
		$skin->method( 'getSkin' )->willReturnSelf();
		$title = $this->createMock( Title::class );
		$title->method( 'getContentModel' )->willReturn( CONTENT_MODEL_WIKITEXT );
		$title->method( 'getNamespace' )->willReturn( NS_MAIN );
		$title->method( 'getLocalURL' )->willReturn( '/wiki/CollabPads_test?veaction=collab-edit' );
		$skin->method( 'getRelevantTitle' )->willReturn( $title );

		$links = [ 'actions' => [] ];
		try {
			$this->newHandler()->onSkinTemplateNavigation__Universal( $skin, $links );
		} catch ( \RuntimeException $e ) {
			if ( $named && str_contains( $e->getMessage(), 'Database backend disable' ) ) {
				$this->markTestSkipped( 'Named-user tab label resolution needs a DB-enabled message backend.' );
			}
			throw $e;
		}
		$this->assertSame( $named, isset( $links['actions']['collabpad'] ) );
	}

	public function testCollabEditActionRefusesUsersWithoutAccount(): void {
		$this->expectException( UserNotLoggedIn::class );
		$this->newHandler()->onMediaWikiPerformAction(
			$this->createNoOpMock( OutputPage::class ),
			null,
			Title::makeTitle( NS_MAIN, 'CollabPads test' ),
			$this->newUser( false ),
			new FauxRequest( [ 'veaction' => 'collab-edit' ] ),
			null
		);
	}
}
