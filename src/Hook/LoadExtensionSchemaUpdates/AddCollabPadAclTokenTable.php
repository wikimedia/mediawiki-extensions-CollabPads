<?php

namespace MediaWiki\Extension\CollabPads\Hook\LoadExtensionSchemaUpdates;

use MediaWiki\Installer\Hook\LoadExtensionSchemaUpdatesHook;
use PopulateCollabPadAclTokenActor;

class AddCollabPadAclTokenTable implements LoadExtensionSchemaUpdatesHook {

	/**
	 * @inheritDoc
	 */
	public function onLoadExtensionSchemaUpdates( $updater ) {
		$dbType = $updater->getDB()->getType();
		$dir = dirname( __DIR__, 3 );

		$updater->addExtensionTable(
			'collabpad_acl_token',
			"$dir/maintenance/db/$dbType/collabpad_acl_token.sql"
		);
		$updater->addExtensionField(
			'collabpad_acl_token',
			'cat_actor',
			"$dir/maintenance/db/$dbType/collabpad_acl_token_actor_patch.sql"
		);
		$updater->modifyExtensionTable(
			'collabpad_acl_token',
			"$dir/maintenance/db/$dbType/collabpad_acl_token_pk_actor_patch.sql"
		);
		$updater->addPostDatabaseUpdateMaintenance( PopulateCollabPadAclTokenActor::class );
	}
}
