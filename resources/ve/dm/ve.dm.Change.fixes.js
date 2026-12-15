/*!
 * Fixes for ve.dm.Change used by CollabPads.
 *
 * Loaded after VisualEditor's ve.dm.Change. Also loaded by the backend's
 * rebase parity simulation (backend/tests/parity), so the fixed behaviour is
 * what the PHP rebaser is tested against.
 */

( function () {
	const getTransactionInfo = ve.dm.Change.static.getTransactionInfo;

	/**
	 * ve.dm.Change#serialize abbreviates a transaction to a plain string ("uniform
	 * insertion") if it continues the previous insertion of the same author. The
	 * deserializer turns such a string back into a pure insertion. The check in
	 * the upstream code ignores removals, so a replacement that starts where the
	 * previous insertion ended loses its removal on the wire, and the documents
	 * of client and server diverge.
	 *
	 * Report no uniform insertion for transactions that remove something, so they
	 * are never abbreviated.
	 *
	 * @param {ve.dm.Transaction} tx
	 * @return {Object|null}
	 */
	ve.dm.Change.static.getTransactionInfo = function ( tx ) {
		const info = getTransactionInfo.call( this, tx );
		if ( info && info.uniformInsert ) {
			const replaceOp = tx.operations.find( ( op ) => op.type === 'replace' );
			if ( replaceOp && replaceOp.remove.length > 0 ) {
				info.uniformInsert = null;
			}
		}
		return info;
	};
}() );
