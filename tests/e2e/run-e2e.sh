#!/usr/bin/env bash
# Runs this extension's E2E tests with Playwright in Docker.
#
# Usage: tests/e2e/run-e2e.sh [-f ENV_FILE] [-u URL] [-n USER1,USER2,...] [-v] [-- <playwright args>]
#   URL, users and password can also come from E2E_BASE_URL, E2E_USERS, E2E_PASSWORD
#   or an env file with these lines: tests/e2e/.env by default (git-ignored, written by
#   create-users.sh), or ENV_FILE, e.g. tests/e2e/.env.<wiki> (git-ignored too) for another
#   wiki. Values from the file win over the environment. Missing values are prompted for.
#   All users share one password. The concurrency test needs 5 users (E2E_MIN_USERS) and
#   lets all given users edit at the same time, so more users mean more load.
#   The long session test (long-session.spec.ts) needs 12 users with the right to upload files
#   and runs for some minutes; all users edit at the same time for at least
#   E2E_LONG_SESSION_SECONDS (default 60). It is skipped with fewer users.
#   -v records the screen of every user's browser (E2E_VIDEO=1) and combines the recordings of
#   each test into one video of all screens, in sync: test-results/<test>/videos/all-users.mp4
#   (needs node and ffmpeg on the host, see stitch-videos.mjs).
#   E2E_LATENCY_MS=<n> delays every request and message to and from the wiki and the
#   collaboration server by n ms in each direction, to test like with a distant server on a
#   local stack. The long session test uses 50 ms unless set (0 turns it off).
#   E2E_CPU_SLOWDOWN=<n> makes the browsers n times slower, like slow computers.
#   E2E_WELCOME_DIALOG=1 shows the welcome dialog of "Edit together" mode to all users.
# The tests need a BlueSpice wiki: they use BlueSpice ContentDroplets and the BlueSpice table
#   dialog, and handle the BlueSpice privacy consent and cookie banner.
# Test users on a wiki that is not a local stack: create them in the wiki, with one password
#   for all and a role that can edit pages (e.g. editor). Privacy consent, cookie banner and
#   the "Edit together" welcome dialog are handled by the tests.
# Examples:
#   tests/e2e/create-users.sh && tests/e2e/run-e2e.sh
#   tests/e2e/run-e2e.sh -- --project=chromium --grep "creates page"
#   tests/e2e/run-e2e.sh -v -f tests/e2e/.env.example-wiki -- --repeat-each=3
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PLAYWRIGHT_IMAGE="mcr.microsoft.com/playwright:v1.56.1-noble" # keep in sync with package.json

env_file="$DIR/.env"
url=""
users=""
while [ $# -gt 0 ]; do
	case "$1" in
		-f) env_file="$2"; [ -f "$env_file" ] || { echo "No env file $env_file" >&2; exit 1; }; shift 2 ;;
		-u) url="$2"; shift 2 ;;
		-n) users="$2"; shift 2 ;;
		-v) E2E_VIDEO=1; shift ;;
		--) shift; break ;;
		*) break ;;
	esac
done

if [ -f "$env_file" ]; then
	set -a
	# shellcheck disable=SC1090
	. "$env_file"
	set +a
fi
E2E_BASE_URL="${url:-${E2E_BASE_URL:-}}"
E2E_USERS="${users:-${E2E_USERS:-}}"

[ -n "${E2E_BASE_URL:-}" ] || read -rp "Wiki base URL (e.g. https://mydev.localhost/w): " E2E_BASE_URL
[ -n "${E2E_USERS:-}" ] || read -rp "Usernames (comma-separated): " E2E_USERS
[ -n "${E2E_PASSWORD:-}" ] || { read -rsp "Password: " E2E_PASSWORD; echo; }
E2E_VIDEO="${E2E_VIDEO:-0}"
export E2E_BASE_URL E2E_USERS E2E_PASSWORD E2E_MIN_USERS E2E_VIDEO

host="$(printf '%s' "$E2E_BASE_URL" | sed -E 's#^[a-z]+://([^/:]+).*#\1#')"
add_host=()
case "$host" in
	*.localhost|localhost) add_host=(--add-host "$host:127.0.0.1") ;;
esac

status=0
docker run --rm --init --ipc=host --network host "${add_host[@]}" \
	--user "$(id -u):$(id -g)" -e HOME=/tmp \
	-e E2E_BASE_URL -e E2E_USERS -e E2E_PASSWORD -e E2E_MIN_USERS -e E2E_VIDEO -e E2E_LATENCY_MS -e E2E_CPU_SLOWDOWN -e E2E_WELCOME_DIALOG -e E2E_LONG_SESSION_SECONDS -e CI \
	-v "$DIR":/e2e -w /e2e \
	"$PLAYWRIGHT_IMAGE" \
	bash -c 'if [ -f package-lock.json ]; then npm ci --no-audit --no-fund --loglevel=error; else npm install --no-package-lock --no-audit --no-fund --loglevel=error; fi && npx playwright test "$@"' _ "$@" || status=$?

# Videos matter most when a test failed, so combine them in any case
if [ "$E2E_VIDEO" = 1 ]; then
	node "$DIR/stitch-videos.mjs" || echo "Combining the videos failed, the recorded frames are in test-results/" >&2
fi
exit "$status"
