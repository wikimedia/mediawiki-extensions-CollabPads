<?php

namespace MediaWiki\Extension\CollabPads\Hook\LoadExtensionSchemaUpdates;

use MediaWiki\Installer\DatabaseUpdater;
use MediaWiki\Installer\Hook\LoadExtensionSchemaUpdatesHook;
use PopulateCollabPadAclTokenActor;
use Wikimedia\Rdbms\IDatabase;

class AddCollabPadAclTokenTable implements LoadExtensionSchemaUpdatesHook {

	private const TABLE = 'collabpad_acl_token';

	/**
	 * Name of the primary key index, by database type. SQLite recreates the table instead.
	 */
	private const PRIMARY_KEY_INDEX = [
		'mysql' => 'PRIMARY',
		'postgres' => 'collabpad_acl_token_pkey',
	];

	/**
	 * @inheritDoc
	 */
	public function onLoadExtensionSchemaUpdates( $updater ) {
		$dbType = $updater->getDB()->getType();
		$dir = dirname( __DIR__, 3 );
		$primaryKeyPatch = "$dir/maintenance/db/$dbType/collabpad_acl_token_pk_actor_patch.sql";

		$updater->addExtensionTable(
			self::TABLE,
			"$dir/maintenance/db/$dbType/collabpad_acl_token.sql"
		);
		$updater->addExtensionField(
			self::TABLE,
			'cat_actor',
			"$dir/maintenance/db/$dbType/collabpad_acl_token_actor_patch.sql"
		);
		// The primary key moves to cat_actor, so fill it in first
		$updater->addExtensionUpdate( [ 'runMaintenance', PopulateCollabPadAclTokenActor::class ] );
		$updater->addExtensionUpdate( [ [ self::class, 'prepareActorPrimaryKey' ], $primaryKeyPatch ] );
		$updater->modifyExtensionTable( self::TABLE, $primaryKeyPatch );
	}

	/**
	 * Make sure the primary key patch can be applied
	 *
	 * Rows without an actor would collide in the new primary key. The code
	 * looks tokens up by actor only, so it cannot read them anyway, and tokens
	 * are created again when needed.
	 *
	 * An earlier run of the patch may have dropped the primary key and then
	 * failed to add the new one. The patch would then fail on dropping it
	 * again. Without a primary key, duplicate rows may have been added since,
	 * so all tokens are deleted and the old primary key is added back.
	 *
	 * @param DatabaseUpdater $updater
	 * @param string $primaryKeyPatch Path of the patch, as passed to modifyExtensionTable()
	 */
	public static function prepareActorPrimaryKey( DatabaseUpdater $updater, string $primaryKeyPatch ): void {
		$db = $updater->getDB();
		if (
			!$db->tableExists( self::TABLE, __METHOD__ ) ||
			$updater->updateRowExists( self::TABLE . '-' . $primaryKeyPatch )
		) {
			return;
		}

		$primaryKeyIndex = self::PRIMARY_KEY_INDEX[ $db->getType() ] ?? null;
		if ( $primaryKeyIndex !== null && !$db->indexExists( self::TABLE, $primaryKeyIndex, __METHOD__ ) ) {
			$db->newDeleteQueryBuilder()
				->deleteFrom( self::TABLE )
				->where( IDatabase::ALL_ROWS )
				->caller( __METHOD__ )
				->execute();
			$updater->output( '...' . self::TABLE . ' had no primary key, deleted '
				. $db->affectedRows() . " tokens and added the old primary key back.\n" );
			$db->query(
				'ALTER TABLE ' . $db->tableName( self::TABLE )
					. ' ADD PRIMARY KEY (cat_user_id, cat_prefixed_page_title)',
				__METHOD__
			);
			return;
		}

		$db->newDeleteQueryBuilder()
			->deleteFrom( self::TABLE )
			->where( [ 'cat_actor' => 0 ] )
			->caller( __METHOD__ )
			->execute();
		$deleted = $db->affectedRows();
		if ( $deleted ) {
			$updater->output( "...deleted $deleted tokens without an actor from " . self::TABLE . ".\n" );
		}
	}
}
