# 003. Keep the backend on PHP (ReactPHP/Ratchet) for now

- Status: proposed
- Date: 2026-12-15
- Ticket: ERM52134

## Context
The ticket asks to decide between the existing PHP implementation and a Node.js
implementation (VisualEditor's own `rebaser` is Node.js). A port to Node.js could reuse
VisualEditor's `ve.dm.RebaseServer` directly instead of a PHP port of it.

## Decision
Stay on PHP (8.5 in the image) with ReactPHP/Ratchet for Phase 1, and make it robust instead:
- The PHP rebaser is verified against VisualEditor's JavaScript with generated parity tests
  (`tests/parity`, 60 scenarios, run by PHPUnit).
- Use the `ev` event loop extension: the default `stream_select()` loop is limited to 1,024
  file descriptors, so a node crashed at about 1,000 connections. With `ext-ev` and a raised
  `nofile` limit, 1,500+ connections per node were tested.
- Keep the history compact in memory (JSON strings, decoded tail only): ~145 bytes per typing
  transaction instead of ~760 bytes as PHP objects.

## Alternatives considered
- Node.js with VisualEditor's `RebaseServer`: no port to maintain, but a rewrite of the whole
  service (ACL, storage, protocol, tests) and a second runtime in the product. The measured
  limits of the PHP node (CPU, ~1,000 continuously typing users) are not caused by PHP itself
  but by the single-threaded design, which Node.js shares.

## Consequences
- The PHP port must follow VisualEditor changes of `ve.dm.Change`/`ve.dm.RebaseServer`; the
  parity tests show deviations when VisualEditor is updated (regenerate the fixtures).
- Ratchet 0.4.4 (2021) is its latest release. On PHP 8.5 it and `ratchet/rfc6455` raise
  deprecation warnings (dynamic properties, implicitly nullable parameters,
  `SplObjectStorage::attach()`/`detach()`/`contains()`); the image's
  production `php.ini` hides them and everything works, but it will break on PHP 9. Before
  that, replace Ratchet with a maintained WebSocket server for ReactPHP; it is only used for
  the transport (`bin/server.php`, `CollabServer`, `ConnectionContext`).
- One node uses one CPU core. Scaling beyond that means more nodes with session-affine routing,
  not more threads.
