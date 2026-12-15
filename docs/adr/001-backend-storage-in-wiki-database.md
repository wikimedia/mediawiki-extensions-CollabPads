# 001. Store backend sessions in the wiki's SQL database instead of MongoDB

- Status: proposed
- Date: 2026-12-15
- Ticket: ERM52134

## Context
The collaboration backend (`backend/`) kept sessions, authors and the complete change history
in MongoDB. Every installation therefore needed a MongoDB instance just for CollabPads, which
is an extra component to operate, back up and secure. BlueSpice already runs MySQL/MariaDB or
PostgreSQL for the wiki.

The old data model stored each session as one document with an ever-growing embedded array
of changes. Every accepted change rewrote that array (read-modify-write), so write cost grew
with the history length.

## Decision
- The backend stores its data in the wiki's database server and database, with its **own
  connection** (PDO, not MediaWiki's load balancer: the backend is a separate process) and the
  wiki's table prefix (`DB_PREFIX`). MySQL/MariaDB and PostgreSQL are supported.
- Three tables, named after the backend: `collabpadsbackend_session`,
  `collabpadsbackend_author`, `collabpadsbackend_change`. The change table is an append-only
  log with one row per accepted change, keyed by `(session, seq)`.
- The **backend owns its schema**: `sql/<type>/NNN_*.sql`, applied by the backend on start
  (`MIGRATE_ON_START`, default on) and recorded in `collabpadsbackend_schema`. MediaWiki's
  `update.php` does not touch these tables, so the backend can be upgraded on its own.
- The wiki-side tables (`collabpad_session`, `collabpad_revision`, `collabpad_acl_token`) are
  unchanged.

## Alternatives considered
- Keep MongoDB: no migration, but keeps the extra component and the rewrite-the-array model.
- A separate database (server) for the backend: possible with the same code (all settings are
  separate), but adds operational effort without a measured need (see consequences).
- Tables managed by MediaWiki (`LoadExtensionSchemaUpdates`): couples backend upgrades to wiki
  upgrades, and the backend cannot use MediaWiki's DB abstraction anyway.

## Consequences
- One component less. Backups of the wiki database include the collaboration sessions.
- Measured load is low (see the Phase 1 report): one backend node at its CPU limit
  (~2,000 changes/s) needs ~10 batched INSERT transactions per second, a few percent of one
  database core; MariaDB 11.8 took ~170,000 changes/s in batched flushes in the benchmark.
- The backend needs `CREATE`/`ALTER` rights for its migrations, or the migrations have to be
  run by an administrator with `MIGRATE_ON_START=0`.
- Existing MongoDB data has to be migrated (Phase 2 of ERM52134, see ADR 005).
