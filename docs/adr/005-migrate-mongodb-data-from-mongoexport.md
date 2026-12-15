# 005. Migrate MongoDB data by importing the output of `mongoexport`

- Status: proposed
- Date: 2026-12-15
- Ticket: ERM52134

## Context
Open sessions of the former backend live in MongoDB and hold unsaved edits, so they must be
moved to the SQL tables of ADR 001 when upgrading. MongoDB has to run during the migration in
any case. The question is how the backend reads the data.

## Decision
The backend image contains `maintenance/importFromMongo.php`, which reads the output of
`mongoexport` (MongoDB Extended JSON, one document per line or `--jsonArray`) from stdin or a
file. Operators pipe one into the other:
`mongoexport ... | docker exec -i collabpads php maintenance/importFromMongo.php`.

The importer keeps author IDs, splits the history into change rows per author, validates
document lengths, never overwrites an existing session, removes a failed partial import, and
repairs characters outside the BMP that the former backend stored as one item plus padding.

## Alternatives considered
- Connect to MongoDB from the importer: one step for operators, but brings back the
  `mongodb` PECL extension and the `mongodb/mongodb` library into the runtime image (longer
  builds, larger image, one more component to keep compatible with new PHP versions) for a
  one-off job, and needs network access from the backend to MongoDB.
- A separate migration image with the MongoDB driver: keeps the runtime image clean, but a
  second image has to be built, published and documented for a one-off job.
- No migration (ask users to finish their sessions before the upgrade): forgotten or crashed
  sessions would lose their unsaved edits.

## Consequences
- No new dependency; the importer is tested with fixtures recorded from the former backend,
  without MongoDB.
- The migration is two tools in one pipeline; `mongoexport` comes with the MongoDB image.
- An export saved to a file contains unsaved page content and must be handled as confidential.
- The importer can be removed once no installation upgrades from a MongoDB-based version.
