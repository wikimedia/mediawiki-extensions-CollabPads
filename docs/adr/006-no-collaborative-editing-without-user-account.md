# 006. No collaborative editing without a user account

- Status: proposed
- Date: 2026-12-15
- Ticket: ERM52134

## Context
CollabPads was built for logged-in users, but nothing stopped anonymous users. On a wiki where
anonymous users may edit, they could open "Edit together", and then:

- All anonymous users of a page share one access token row (user ID 0), and the first
  connection consumes it.
- The backend's ACL check resolves an unknown or missing token to an anonymous user. As
  anonymous users may edit, any string was accepted as a token.
- The ACL check runs in a request from the backend to the wiki, so an anonymous user's name is
  the backend server's IP address. The backend identifies authors by name, so all anonymous
  users became one author: the second one was refused as "already logged in", and their
  changes were attributed to the server's IP.
- The wiki-side session routes (create, delete, record revision participants) had no checks at
  all.

Temporary accounts (MediaWiki 1.47) are registered users with their own name and actor, so they
would work technically. But they are the way MediaWiki handles anonymous editing, and their
names are not meaningful to the other participants of a session.

## Decision
Collaborative editing needs a named user account (`Authority::isNamed()`): anonymous users and
temporary accounts can not use it. This is checked in every entry point:

- The "Edit together" content action is not shown.
- `veaction=collab-edit` shows a "login required" page (`UserNotLoggedIn`) instead of the
  editor, before an access token is created.
- `POST /collabpads/accesstoken/{pageTitle}` returns 403.
- The backend's ACL check (`GET /collabpads/acl/{pageTitle}/{token}`) denies access, which also
  closes the gap of unknown tokens.
- `session/create`, `session/delete` and `session/recordrevisionparticipants` return 403.

The read-only routes (`session/exists`, `session/start`, `allsessions`) stay as they are. The
backend needs no change: it only accepts users that the ACL check confirms.

## Alternatives considered
- Support anonymous users properly: one author per connection, a real token per anonymous user,
  and a meaningful name. Much more work for a case BlueSpice wikis rarely have (anonymous users
  can not even read on BlueSpice Galaxy), and anonymous names would still mean nothing to the
  other participants.
- Allow temporary accounts: technically possible, but inconsistent with refusing anonymous users,
  as a visitor gets a temporary account with their first normal edit.
- A new user right (e.g. `collabpads-edit`) that anonymous users do not get: more flexible, but a
  configuration change for every wiki and easy to grant to `*` by mistake.

## Consequences
- On wikis where anonymous users may edit, they can not edit a page while a collaborative
  session for it is open, as normal editing is blocked during a session.
- Behaviour change for anonymous users and temporary accounts only; no change for named users,
  no schema change and no new interface.
