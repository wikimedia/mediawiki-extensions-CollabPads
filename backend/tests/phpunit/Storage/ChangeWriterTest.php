<?php

namespace MediaWiki\Extension\CollabPads\Backend\Tests\Storage;

use MediaWiki\Extension\CollabPads\Backend\Model\Change;
use MediaWiki\Extension\CollabPads\Backend\Model\Transaction;
use MediaWiki\Extension\CollabPads\Backend\Storage\ChangeWriter;
use MediaWiki\Extension\CollabPads\Backend\Storage\InMemorySessionStore;
use MediaWiki\Extension\CollabPads\Backend\Storage\PendingChange;
use PHPUnit\Framework\TestCase;
use Psr\Log\NullLogger;

/**
 * @covers \MediaWiki\Extension\CollabPads\Backend\Storage\ChangeWriter
 * @covers \MediaWiki\Extension\CollabPads\Backend\Storage\PendingChange
 * @covers \MediaWiki\Extension\CollabPads\Backend\Storage\InMemorySessionStore
 */
class ChangeWriterTest extends TestCase {

	/**
	 * @param int $sessionId
	 * @param int $seq
	 * @return PendingChange
	 */
	private function change( int $sessionId, int $seq ): PendingChange {
		$tx = new Transaction( [ [ 'type' => 'replace', 'remove' => [], 'insert' => [ 'x' ] ] ], 1 );
		return new PendingChange( $sessionId, 1, new Change( $seq, [ $tx ] ) );
	}

	public function testBatchesAndReportsPersistedLength() {
		$store = new InMemorySessionStore();
		$writer = new ChangeWriter( $store, new NullLogger() );
		$persisted = [];
		$writer->addPersistedListener( static function ( $sessionId, $length ) use ( &$persisted ) {
			$persisted[$sessionId] = $length;
		} );
		$this->assertTrue( $writer->flush() );
		$this->assertSame( 0, $store->appendCalls );

		$writer->enqueue( $this->change( 1, 0 ) );
		$writer->enqueue( $this->change( 1, 1 ) );
		$writer->enqueue( $this->change( 2, 0 ) );
		$this->assertTrue( $writer->hasPending( 1 ) );
		$this->assertTrue( $writer->flush() );
		$this->assertSame( 1, $store->appendCalls );
		$this->assertSame( [ 1 => 2, 2 => 1 ], $persisted );
		$this->assertSame( 0, $writer->getQueueLength() );
		$this->assertSame( 3, $writer->getStats()['changesWritten'] );
	}

	public function testFailedWritesAreRetried() {
		$store = new InMemorySessionStore();
		$writer = new ChangeWriter( $store, new NullLogger() );
		$writer->enqueue( $this->change( 1, 0 ) );
		$store->failWrites = true;
		$this->assertFalse( $writer->flush() );
		$this->assertSame( 1, $writer->getQueueLength() );
		$writer->enqueue( $this->change( 1, 1 ) );
		$store->failWrites = false;
		$this->assertTrue( $writer->flush() );
		$this->assertSame( [ 0, 1 ], array_keys( $store->changes[1] ) );
		$this->assertSame( 1, $writer->getStats()['failedFlushes'] );
	}

	public function testOneBadSessionDoesNotBlockOthers() {
		$store = new InMemorySessionStore();
		$writer = new ChangeWriter( $store, new NullLogger() );
		// Session 1 already has seq 0: duplicate key
		$store->changes[1][0] = [ 1, 1, '{}' ];
		$writer->enqueue( $this->change( 1, 0 ) );
		$writer->enqueue( $this->change( 2, 0 ) );
		$this->assertFalse( $writer->flush() );
		$this->assertArrayHasKey( 0, $store->changes[2] );
		$this->assertSame( 1, $writer->getQueueLength() );
		$this->assertTrue( $writer->hasPending( 1 ) );
		$this->assertFalse( $writer->hasPending( 2 ) );
	}

	public function testDiscard() {
		$store = new InMemorySessionStore();
		$writer = new ChangeWriter( $store, new NullLogger() );
		$writer->enqueue( $this->change( 1, 0 ) );
		$writer->enqueue( $this->change( 2, 0 ) );
		$writer->discard( 1 );
		$this->assertFalse( $writer->hasPending( 1 ) );
		$this->assertTrue( $writer->hasPending( 2 ) );
	}

	public function testPayloadRoundTrip() {
		$tx = new Transaction( [
			[ 'type' => 'retain', 'length' => 3 ],
			[ 'type' => 'replace', 'remove' => [], 'insert' => [ "\u{F0000}", 'b' ] ],
		], 4 );
		$change = new Change( 7, [ $tx ] );
		$pending = new PendingChange( 1, 4, $change );
		$this->assertSame( 7, $pending->seq );
		$this->assertSame( 1, $pending->length );
		$this->assertStringNotContainsString( 'start', $pending->payload );
		$decoded = PendingChange::decodePayload( 7, $pending->payload );
		$this->assertEquals( $change->serialize(), $decoded->serialize() );
	}
}
