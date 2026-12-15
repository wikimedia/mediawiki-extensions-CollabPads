# 004. Client reconnect with a new access token

- Status: proposed
- Date: 2026-12-15
- Ticket: ERM52134

## Context
The client connects with a one-time access token (`collabpad_acl_token`) that the wiki puts into
the page. Socket.IO's automatic reconnect reused that token, which the backend's ACL check had
already consumed, so every reconnect failed; and the client reset its rebase state on
disconnect, so changes typed while offline were lost or diverged. The only way out was
reloading the page.

## Decision
- New REST route `POST /collabpads/accesstoken/{pageTitle}` (CSRF token in the body, `read` and
  `edit` rights on the page) returns a new one-time token (or the user's unused one).
- The client disables Socket.IO's own reconnect and reconnects itself with exponential backoff
  (1 s up to 30 s, 10 attempts), each time with a new token, its author id and a per-author
  reconnect token issued by the backend on `registered`. With that token the backend lets the
  client take over its author even if the old connection is not closed yet.
- On `initDoc` after a reconnect, the client accepts the changes it missed (in runs of one
  author, which rebases its own unconfirmed changes over them) and submits its unconfirmed
  changes again. If the server's history is shorter than what the client saw confirmed, the
  client shows a dialog and reloads instead of diverging.

## Alternatives considered
- Reload the page on every disconnect: simple, but loses the user's unsent changes and is
  disruptive on flaky networks and during backend restarts.
- Reusable (non one-time) tokens: weaker; a leaked token would allow joining any time.

## Consequences
- A backend restart or a short network failure no longer interrupts editing.
- Public interface change: one new REST route.
