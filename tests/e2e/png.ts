import { deflateSync } from 'node:zlib';

/* eslint-disable no-bitwise -- CRC-32 of the PNG chunks */

const CRC_TABLE = Array.from( { length: 256 }, ( v, n ) => {
	let c = n;
	for ( let k = 0; k < 8; k++ ) {
		c = c & 1 ? 0xedb88320 ^ ( c >>> 1 ) : c >>> 1;
	}
	return c >>> 0;
} );

function crc32( data: Buffer ): number {
	let c = 0xffffffff;
	for ( const byte of data ) {
		c = CRC_TABLE[ ( c ^ byte ) & 0xff ] ^ ( c >>> 8 );
	}
	return ( c ^ 0xffffffff ) >>> 0;
}

function chunk( type: string, data: Buffer ): Buffer {
	const length = Buffer.alloc( 4 );
	length.writeUInt32BE( data.length );
	const typeAndData = Buffer.concat( [ Buffer.from( type, 'latin1' ), data ] );
	const crc = Buffer.alloc( 4 );
	crc.writeUInt32BE( crc32( typeAndData ) );
	return Buffer.concat( [ length, typeAndData, crc ] );
}

/**
 * A PNG image with a color gradient. The comment makes the file unique, so that the wiki
 * doesn't refuse the upload as a duplicate of an earlier one.
 *
 * @param width
 * @param height
 * @param comment
 * @return The file
 */
export function gradientPng( width: number, height: number, comment: string ): Buffer {
	const header = Buffer.alloc( 13 );
	header.writeUInt32BE( width, 0 );
	header.writeUInt32BE( height, 4 );
	header[ 8 ] = 8; // bits per channel
	header[ 9 ] = 2; // RGB
	const rowLength = width * 3 + 1;
	const pixels = Buffer.alloc( rowLength * height );
	for ( let y = 0; y < height; y++ ) {
		// Each row starts with filter type 0
		for ( let x = 0; x < width; x++ ) {
			const offset = y * rowLength + 1 + x * 3;
			pixels[ offset ] = Math.floor( x * 255 / width );
			pixels[ offset + 1 ] = Math.floor( y * 255 / height );
			pixels[ offset + 2 ] = 160;
		}
	}
	return Buffer.concat( [
		Buffer.from( [ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a ] ),
		chunk( 'IHDR', header ),
		chunk( 'tEXt', Buffer.from( `Comment\0${ comment }`, 'latin1' ) ),
		chunk( 'IDAT', deflateSync( pixels ) ),
		chunk( 'IEND', Buffer.alloc( 0 ) ),
	] );
}
