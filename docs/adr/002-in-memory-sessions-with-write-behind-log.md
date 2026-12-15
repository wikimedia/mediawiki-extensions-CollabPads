# 002. In-memory session state with a batched write-behind change log

- Status: proposed
- Date: 2026-12-15
- Ticket: ERM52134

## Context
The old backend read and wrote the database synchronously inside the WebSocket message
handler for every change (load the session, rebase, write the session back). The rebase
itself needs only the recent history, and ReactPHP runs everything on one thread, so every
blocking database round trip stalled all connections of the node.

## Decision
- A session that has connected users is **loaded into memory** on one backend node and owned by
  it through a lease in the database (`cps_node`, `cps_lease_until`, renewed every
  `LEASE_SECONDS / 3`). Rebasing (`Rebaser`) works on that state only and does no I/O.
- Accepted changes are broadcast immediately and queued; a timer **flushes the queue every
  `FLUSH_INTERVAL_MS` (100 ms)** in one transaction with multi-row INSERTs. A failed flush is
  retried; on shutdown the queue is flushed before the process exits.
- Memory per session is bounded: the history is kept as JSON strings with only a short decoded
  tail (`History`), and only the last `HISTORY_MEMORY_LIMIT` transactions stay in memory; older
  ones are read back from the log when a client needs them.
- Idle sessions (no connections for `IDLE_SECONDS`) are unloaded and their lease released.

## Alternatives considered
- Synchronous write per change (as before, just with SQL): simplest durability, but one
  blocking round trip per change on the event loop; at 1,000 changes/s that is the whole time
  budget of the loop.
- Asynchronous DB driver (e.g. `react/mysql`): non-blocking, but MySQL only, a new dependency,
  and still one write per change. Batching gives the same benefit with PDO for both databases.

## Consequences
- A crash of a node loses at most the last flush interval of accepted changes. Clients that
  already saw those changes detect the gap on reconnect (server history shorter than their
  confirmed history) and are asked to reload instead of silently diverging.
- A session must be served by the node that holds its lease. More than one node needs
  session-affine routing (see the Phase 1 report); a node refuses sessions leased elsewhere.
- Database load is a few transactions per second per node, independent of the number of users.
