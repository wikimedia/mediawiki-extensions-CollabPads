<?php

namespace MediaWiki\Extension\CollabPads\Tests\Hook\LoadExtensionSchemaUpdates;

use MediaWiki\Extension\CollabPads\Hook\LoadExtensionSchemaUpdates\AddCollabPadAclTokenTable;
use MediaWiki\Installer\DatabaseUpdater;
use MediaWikiIntegrationTestCase;

/**
 * @covers \MediaWiki\Extension\CollabPads\Hook\LoadExtensionSchemaUpdates\AddCollabPadAclTokenTable
 * @group Database
 */
class AddCollabPadAclTokenTableTest extends MediaWikiIntegrationTestCase {

	private const TABLE = 'collabpad_acl_token';

	/** @var string */
	private string $patch;

	protected function setUp(): void {
		parent::setUp();
		if ( $this->getDb()->getType() !== 'mysql' ) {
			$this->markTestSkipped( 'Changes the primary key with MySQL syntax' );
		}
		$this->patch = dirname( __DIR__, 4 ) . '/maintenance/db/mysql/collabpad_acl_token_pk_actor_patch.sql';
	}

	/**
	 * @param bool $migrated Whether the patch is recorded as applied
	 * @return DatabaseUpdater
	 */
	private function getUpdater( bool $migrated = false ): DatabaseUpdater {
		$updater = $this->createMock( DatabaseUpdater::class );
		$updater->method( 'getDB' )->willReturn( $this->getDb() );
		$updater->method( 'updateRowExists' )
			->with( self::TABLE . '-' . $this->patch )
			->willReturn( $migrated );
		return $updater;
	}

	/**
	 * @param string[]|null $primaryKey Columns, or null for none
	 */
	private function setPrimaryKey( ?array $primaryKey ): void {
		$db = $this->getDb();
		$table = $db->tableName( self::TABLE );
		if ( $db->indexExists( self::TABLE, 'PRIMARY', __METHOD__ ) ) {
			$db->query( "ALTER TABLE $table DROP PRIMARY KEY", __METHOD__ );
		}
		if ( $primaryKey ) {
			$db->query( "ALTER TABLE $table ADD PRIMARY KEY (" . implode( ', ', $primaryKey ) . ')', __METHOD__ );
		}
	}

	/**
	 * @param array[] $rows [ user ID, actor ID, page ]
	 */
	private function insertTokens( array $rows ): void {
		foreach ( $rows as [ $userId, $actorId, $page ] ) {
			$this->getDb()->newInsertQueryBuilder()
				->insertInto( self::TABLE )
				->row( [
					'cat_user_id' => $userId,
					'cat_actor' => $actorId,
					'cat_prefixed_page_title' => $page,
					'cat_token' => "token-$userId-$page",
				] )
				->caller( __METHOD__ )
				->execute();
		}
	}

	/**
	 * @return string[] "actor:page" of each row
	 */
	private function getTokens(): array {
		$rows = $this->getDb()->newSelectQueryBuilder()
			->select( [ 'cat_actor', 'cat_prefixed_page_title' ] )
			->from( self::TABLE )
			->orderBy( [ 'cat_actor', 'cat_prefixed_page_title' ] )
			->caller( __METHOD__ )
			->fetchResultSet();
		$tokens = [];
		foreach ( $rows as $row ) {
			$tokens[] = "$row->cat_actor:$row->cat_prefixed_page_title";
		}
		return $tokens;
	}

	/**
	 * @return string[] Columns of the primary key
	 */
	private function getPrimaryKey(): array {
		$rows = $this->getDb()->query(
			'SHOW INDEX FROM ' . $this->getDb()->tableName( self::TABLE ) . " WHERE Key_name = 'PRIMARY'",
			__METHOD__
		);
		$columns = [];
		foreach ( $rows as $row ) {
			$columns[] = $row->Column_name;
		}
		return $columns;
	}

	public function testDeletesTokensWithoutActorBeforeThePatch() {
		$this->setPrimaryKey( [ 'cat_user_id', 'cat_prefixed_page_title' ] );
		$this->insertTokens( [
			[ 1, 0, 'Page' ],
			[ 2, 0, 'Page' ],
			[ 3, 30, 'Page' ],
			[ 3, 30, 'Other' ],
		] );

		AddCollabPadAclTokenTable::prepareActorPrimaryKey( $this->getUpdater(), $this->patch );
		$this->getDb()->sourceFile( $this->patch );

		$this->assertSame( [ '30:Other', '30:Page' ], $this->getTokens() );
		$this->assertSame( [ 'cat_actor', 'cat_prefixed_page_title' ], $this->getPrimaryKey() );
	}

	public function testRepairsTableWithoutPrimaryKey() {
		// An earlier run of the patch dropped the primary key, adding the new one failed
		$this->setPrimaryKey( null );
		$this->insertTokens( [
			[ 1, 0, 'Page' ],
			[ 2, 0, 'Page' ],
			[ 3, 30, 'Page' ],
			[ 3, 30, 'Page' ],
		] );

		AddCollabPadAclTokenTable::prepareActorPrimaryKey( $this->getUpdater(), $this->patch );
		$this->assertSame( [ 'cat_user_id', 'cat_prefixed_page_title' ], $this->getPrimaryKey() );
		$this->getDb()->sourceFile( $this->patch );

		$this->assertSame( [], $this->getTokens() );
		$this->assertSame( [ 'cat_actor', 'cat_prefixed_page_title' ], $this->getPrimaryKey() );
	}

	public function testLeavesMigratedTableAlone() {
		$this->setPrimaryKey( [ 'cat_actor', 'cat_prefixed_page_title' ] );
		$this->insertTokens( [
			[ 0, 0, 'Page' ],
			[ 3, 30, 'Page' ],
		] );

		AddCollabPadAclTokenTable::prepareActorPrimaryKey( $this->getUpdater( true ), $this->patch );

		$this->assertSame( [ '0:Page', '30:Page' ], $this->getTokens() );
	}
}
