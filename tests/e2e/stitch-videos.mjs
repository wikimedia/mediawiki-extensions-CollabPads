/**
 * Combines the screen recordings of an E2E test into one video that shows the screens of all
 * users in a grid, in sync. The tests record the screen of every browser as frames with the time
 * each was shown (run-e2e.sh -v, or E2E_VIDEO=1) and list them in videos/videos.json of the
 * test's output folder.
 *
 * Usage: node tests/e2e/stitch-videos.mjs [TEST_OUTPUT_DIR...]
 *   Without arguments, every test in tests/e2e/test-results is processed.
 *   Writes <TEST_OUTPUT_DIR>/videos/all-users.mp4.
 *   E2E_VIDEO_TILE_WIDTH sets the width of one screen in pixels (default 640).
 * Needs ffmpeg with libx264, drawtext and xstack (the ffmpeg package of most Linux distributions).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TILE_WIDTH = 2 * Math.floor( Math.max( 160, Number( process.env.E2E_VIDEO_TILE_WIDTH ) || 640 ) / 2 );
const TILE_HEIGHT = Math.round( TILE_WIDTH * 9 / 32 ) * 2;
const FONT_SIZE = Math.round( TILE_HEIGHT / 18 );

/**
 * Text for drawtext, limited to characters that need no escaping in a filter graph
 *
 * @param {string} text
 * @return {string}
 */
function label( text ) {
	return text.replace( /[^A-Za-z0-9 _.#()-]/g, '?' );
}

/**
 * Write a list for ffmpeg's concat demuxer that shows every frame until the next one came
 *
 * @param {string} dir Folder of the frames
 * @param {{file: string, time: number}[]} frames
 * @param {number} end Time the recording ended
 * @return {string} Path of the list
 */
function writeFrameList( dir, frames, end ) {
	const lines = [ 'ffconcat version 1.0' ];
	frames.forEach( ( frame, i ) => {
		const next = i + 1 < frames.length ? frames[ i + 1 ].time : Math.max( end, frame.time + 0.04 );
		lines.push( `file '${ frame.file }'`, `duration ${ Math.max( next - frame.time, 0.001 ).toFixed( 3 ) }` );
	} );
	// The demuxer ignores the duration of the last entry
	lines.push( `file '${ frames[ frames.length - 1 ].file }'` );
	const list = join( dir, 'frames.ffconcat' );
	writeFileSync( list, lines.join( '\n' ) + '\n' );
	return list;
}

/**
 * @param {string} videoDir Folder with videos.json and the recordings it lists
 * @return {string} Path of the combined video
 */
function stitch( videoDir ) {
	const videos = JSON.parse( readFileSync( join( videoDir, 'videos.json' ), 'utf8' ) )
		.filter( ( video ) => video.frames.length )
		.sort( ( a, b ) => a.frames[ 0 ].time - b.frames[ 0 ].time );
	if ( !videos.length ) {
		throw new Error( 'no frames recorded' );
	}
	const t0 = videos[ 0 ].frames[ 0 ].time;
	const seen = {};
	const inputs = videos.flatMap( ( video ) => [ '-f', 'concat', '-safe', '0', '-i', writeFrameList(
		join( videoDir, video.dir ), video.frames, video.end || video.frames[ video.frames.length - 1 ].time + 1
	) ] );
	const filters = videos.map( ( video, i ) => {
		seen[ video.user ] = ( seen[ video.user ] || 0 ) + 1;
		const name = label( seen[ video.user ] > 1 ? `${ video.user } (${ seen[ video.user ] })` : video.user );
		const offset = ( video.frames[ 0 ].time - t0 ).toFixed( 3 );
		// Each screen starts with its first frame; the last frame stays when the browser closed
		return `[${ i }:v]setpts=PTS-STARTPTS,fps=25,scale=${ TILE_WIDTH }:${ TILE_HEIGHT },` +
			`tpad=start_duration=${ offset }:color=black,` +
			`drawtext=text='${ name }':x=8:y=8:fontsize=${ FONT_SIZE }:fontcolor=white:` +
			`box=1:boxcolor=black@0.6:boxborderw=6[v${ i }]`;
	} );

	const columns = Math.ceil( Math.sqrt( videos.length ) );
	let grid = 'v0';
	if ( videos.length > 1 ) {
		const layout = videos.map( ( v, i ) => `${ ( i % columns ) * TILE_WIDTH }_${ Math.floor( i / columns ) * TILE_HEIGHT }` );
		filters.push( `${ videos.map( ( v, i ) => `[v${ i }]` ).join( '' ) }xstack=inputs=${ videos.length }:` +
			`layout=${ layout.join( '|' ) }:fill=black[grid]` );
		grid = 'grid';
	}
	// Time since the first frame
	filters.push( `[${ grid }]drawtext=text='%{pts\\:hms}':x=w-tw-8:y=h-th-8:fontsize=${ FONT_SIZE }:` +
		'fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=6[out]' );

	const output = join( videoDir, 'all-users.mp4' );
	execFileSync( 'ffmpeg', [
		'-hide_banner', '-loglevel', 'error', '-y',
		...inputs,
		'-filter_complex', filters.join( ';' ), '-map', '[out]',
		'-r', '25', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p',
		output
	], { stdio: 'inherit' } );
	return output;
}

const resultsDir = join( dirname( fileURLToPath( import.meta.url ) ), 'test-results' );
const testDirs = process.argv.length > 2 ?
	process.argv.slice( 2 ) :
	( existsSync( resultsDir ) ? readdirSync( resultsDir ).map( ( name ) => join( resultsDir, name ) ) : [] );
let failed = false;
for ( const testDir of testDirs ) {
	const videoDir = join( testDir, 'videos' );
	if ( !existsSync( join( videoDir, 'videos.json' ) ) ) {
		continue;
	}
	try {
		console.log( `Combined video: ${ stitch( videoDir ) }` );
	} catch ( e ) {
		console.error( `Could not combine the videos in ${ videoDir }: ${ e.message }` );
		failed = true;
	}
}
process.exitCode = failed ? 1 : 0;
