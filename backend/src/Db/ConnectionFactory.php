<?php

namespace MediaWiki\Extension\CollabPads\Backend\Db;

use PDO;

class ConnectionFactory {

	/**
	 * @param DbConfig $config
	 * @return PDO
	 */
	public static function create( DbConfig $config ): PDO {
		$options = [
			PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
			PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
			PDO::ATTR_EMULATE_PREPARES => false,
			PDO::ATTR_STRINGIFY_FETCHES => false,
			PDO::ATTR_TIMEOUT => 5,
		];
		if ( $config->type === DbConfig::TYPE_MYSQL ) {
			$dsn = sprintf(
				'mysql:host=%s;port=%d;dbname=%s;charset=binary', $config->host, $config->port, $config->name
			);
			// rowCount() of UPDATE returns matched instead of changed rows (needed for leases)
			// Pdo\Mysql exists since PHP 8.4; the PDO constant is deprecated since 8.5
			$foundRows = defined( 'Pdo\Mysql::ATTR_FOUND_ROWS' )
				? constant( 'Pdo\Mysql::ATTR_FOUND_ROWS' )
				: PDO::MYSQL_ATTR_FOUND_ROWS;
			$options[$foundRows] = true;
			$pdo = new PDO( $dsn, $config->user, $config->password, $options );
			// Strict mode, so that truncation fails instead of silently corrupting data
			$pdo->exec( "SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION'" );
		} else {
			$dsn = sprintf( 'pgsql:host=%s;port=%d;dbname=%s', $config->host, $config->port, $config->name );
			$pdo = new PDO( $dsn, $config->user, $config->password, $options );
			$pdo->exec( "SET client_encoding TO 'UTF8'" );
		}
		return $pdo;
	}
}
