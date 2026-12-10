<?php

use MediaWiki\Maintenance\LoggedUpdateMaintenance;

$IP = getenv( 'MW_INSTALL_PATH' );
if ( $IP === false ) {
	$IP = __DIR__ . '/../../..';
}
require_once "$IP/maintenance/Maintenance.php";

class PopulateCollabPadAclTokenActor extends LoggedUpdateMaintenance {

	public function __construct() {
		parent::__construct();
		$this->addDescription( 'Populates collabpad_acl_token.cat_actor from collabpad_acl_token.cat_user_id' );
		$this->setBatchSize( 100 );
		$this->requireExtension( 'CollabPads' );
	}

	/**
	 * @return string
	 */
	protected function getUpdateKey() {
		return 'CollabPads-' . __CLASS__;
	}

	/**
	 * @return bool
	 */
	protected function doDBUpdates() {
		$dbw = $this->getPrimaryDB();
		if ( !$dbw->fieldExists( 'collabpad_acl_token', 'cat_actor', __METHOD__ ) ) {
			$this->output( "Field collabpad_acl_token.cat_actor does not exist, run update.php first\n" );
			return false;
		}
		$userIdentityLookup = $this->getServiceContainer()->getUserIdentityLookup();
		$actorNormalization = $this->getServiceContainer()->getActorNormalization();

		$updated = 0;
		$unknown = 0;
		$lastUserId = 0;
		while ( true ) {
			$userIds = $dbw->newSelectQueryBuilder()
				->select( 'cat_user_id' )
				->distinct()
				->from( 'collabpad_acl_token' )
				->where( [
					'cat_actor' => 0,
					$dbw->expr( 'cat_user_id', '>', $lastUserId ),
				] )
				->orderBy( 'cat_user_id' )
				->limit( $this->getBatchSize() )
				->caller( __METHOD__ )
				->fetchFieldValues();
			if ( !$userIds ) {
				break;
			}
			foreach ( $userIds as $userId ) {
				$lastUserId = (int)$userId;
				$user = $userIdentityLookup->getUserIdentityByUserId( $lastUserId );
				if ( !$user ) {
					$this->output( "User with ID $lastUserId does not exist, skipping\n" );
					$unknown++;
					continue;
				}
				$actorId = $actorNormalization->acquireActorId( $user, $dbw );
				$dbw->newUpdateQueryBuilder()
					->update( 'collabpad_acl_token' )
					->set( [ 'cat_actor' => $actorId ] )
					->where( [ 'cat_user_id' => $lastUserId, 'cat_actor' => 0 ] )
					->caller( __METHOD__ )
					->execute();
				$updated += $dbw->affectedRows();
			}
			$this->waitForReplication();
		}

		$this->output( "Populated cat_actor for $updated rows, $unknown unknown user IDs skipped\n" );
		return true;
	}
}

$maintClass = PopulateCollabPadAclTokenActor::class;
require_once RUN_MAINTENANCE_IF_MAIN;
