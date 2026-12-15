<?php

namespace MediaWiki\Extension\CollabPads\Backend\Storage;

use Psr\Log\LoggerInterface;
use Throwable;

/**
 * Write-behind buffer for the change log.
 *
 * Accepted changes are broadcast from memory immediately and queued here;
 * flush() writes all queued changes in one transaction. It is called by a
 * periodic timer (default every 100 ms), so the event loop blocks on the
 * database at most once per interval, independent of the number of changes.
 *
 * If a flush fails, the changes stay queued and are retried with the next
 * flush. A crash loses at most the changes of one interval (plus the retry
 * backlog); clients that are ahead of the stored history are resynchronised
 * on reconnect (see ADR 002).
 */
class ChangeWriter {

	/** @var ISessionStore */
	private ISessionStore $store;

	/** @var LoggerInterface */
	private LoggerInterface $logger;

	/** @var PendingChange[] */
	private array $queue = [];

	/** @var array Statistics for the health endpoint */
	private array $stats = [
		'flushes' => 0,
		'failedFlushes' => 0,
		'changesWritten' => 0,
		'bytesWritten' => 0,
		'lastFlushMs' => 0.0,
		'maxFlushMs' => 0.0,
		'totalFlushMs' => 0.0,
	];

	/** @var callable[] Called with ( int $sessionId, int $persistedLength ) after a successful flush */
	private array $onPersisted = [];

	/**
	 * @param ISessionStore $store
	 * @param LoggerInterface $logger
	 */
	public function __construct( ISessionStore $store, LoggerInterface $logger ) {
		$this->store = $store;
		$this->logger = $logger;
	}

	/**
	 * @param callable $callback
	 */
	public function addPersistedListener( callable $callback ): void {
		$this->onPersisted[] = $callback;
	}

	/**
	 * @param PendingChange $change
	 */
	public function enqueue( PendingChange $change ): void {
		$this->queue[] = $change;
	}

	/**
	 * @return int
	 */
	public function getQueueLength(): int {
		return count( $this->queue );
	}

	/**
	 * @param int $sessionId
	 * @return bool
	 */
	public function hasPending( int $sessionId ): bool {
		foreach ( $this->queue as $change ) {
			if ( $change->sessionId === $sessionId ) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Drop queued changes of a deleted session
	 *
	 * @param int $sessionId
	 */
	public function discard( int $sessionId ): void {
		$this->queue = array_values( array_filter(
			$this->queue,
			static fn ( PendingChange $c ) => $c->sessionId !== $sessionId
		) );
	}

	/**
	 * Write all queued changes
	 *
	 * All changes are written in one transaction. If that fails and changes of
	 * several sessions are queued, each session is written on its own, so that
	 * one bad session does not hold back the others.
	 *
	 * @return bool False if some changes could not be written (they stay queued)
	 */
	public function flush(): bool {
		if ( !$this->queue ) {
			return true;
		}
		$batch = $this->queue;
		$this->queue = [];
		if ( $this->write( $batch ) ) {
			return true;
		}
		$bySession = [];
		foreach ( $batch as $change ) {
			$bySession[$change->sessionId][] = $change;
		}
		$failed = [];
		if ( count( $bySession ) > 1 ) {
			foreach ( $bySession as $changes ) {
				if ( !$this->write( $changes ) ) {
					array_push( $failed, ...$changes );
				}
			}
		} else {
			$failed = $batch;
		}
		// Keep the order: failed changes first, then whatever was queued meanwhile
		$this->queue = array_merge( $failed, $this->queue );
		return !$failed;
	}

	/**
	 * @param PendingChange[] $batch
	 * @return bool
	 */
	private function write( array $batch ): bool {
		$started = hrtime( true );
		try {
			$this->store->appendChanges( $batch );
		} catch ( Throwable $e ) {
			$this->stats['failedFlushes']++;
			$this->logger->error( 'Writing {count} changes failed, will retry: {message}', [
				'count' => count( $batch ),
				'message' => $e->getMessage()
			] );
			return false;
		}
		$ms = ( hrtime( true ) - $started ) / 1e6;
		$this->stats['flushes']++;
		$this->stats['changesWritten'] += count( $batch );
		$this->stats['lastFlushMs'] = round( $ms, 3 );
		$this->stats['maxFlushMs'] = round( max( $this->stats['maxFlushMs'], $ms ), 3 );
		$this->stats['totalFlushMs'] += $ms;
		$persisted = [];
		foreach ( $batch as $change ) {
			$this->stats['bytesWritten'] += strlen( $change->payload );
			$persisted[$change->sessionId] = max( $persisted[$change->sessionId] ?? 0, $change->seq + $change->length );
		}
		foreach ( $persisted as $sessionId => $length ) {
			foreach ( $this->onPersisted as $callback ) {
				$callback( $sessionId, $length );
			}
		}
		return true;
	}

	/**
	 * @return array
	 */
	public function getStats(): array {
		return $this->stats + [ 'queued' => count( $this->queue ) ];
	}
}
