#!/usr/bin/env bash
# Runs this extension's E2E tests with Playwright in Docker.
#
# Usage: tests/e2e/run-e2e.sh [-u URL] [-n USER1,USER2,...] [-- <playwright args>]
#   URL, users and password can also come from E2E_BASE_URL, E2E_USERS, E2E_PASSWORD
#   or tests/e2e/.env (git-ignored, see create-users.sh). Missing values are prompted for.
#   All users share one password. The concurrency test needs 5 users (E2E_MIN_USERS).
# Examples:
#   tests/e2e/create-users.sh && tests/e2e/run-e2e.sh
#   tests/e2e/run-e2e.sh -- --project=chromium --grep "creates page"
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PLAYWRIGHT_IMAGE="mcr.microsoft.com/playwright:v1.56.1-noble" # keep in sync with package.json

[ -f "$DIR/.env" ] && set -a && . "$DIR/.env" && set +a

while [ $# -gt 0 ]; do
	case "$1" in
		-u) E2E_BASE_URL="$2"; shift 2 ;;
		-n) E2E_USERS="$2"; shift 2 ;;
		--) shift; break ;;
		*) break ;;
	esac
done

[ -n "${E2E_BASE_URL:-}" ] || read -rp "Wiki base URL (e.g. https://mydev.localhost/w): " E2E_BASE_URL
[ -n "${E2E_USERS:-}" ] || read -rp "Usernames (comma-separated): " E2E_USERS
[ -n "${E2E_PASSWORD:-}" ] || { read -rsp "Password: " E2E_PASSWORD; echo; }
export E2E_BASE_URL E2E_USERS E2E_PASSWORD E2E_MIN_USERS

host="$(printf '%s' "$E2E_BASE_URL" | sed -E 's#^[a-z]+://([^/:]+).*#\1#')"
add_host=()
case "$host" in
	*.localhost|localhost) add_host=(--add-host "$host:127.0.0.1") ;;
esac

docker run --rm --init --ipc=host --network host "${add_host[@]}" \
	--user "$(id -u):$(id -g)" -e HOME=/tmp \
	-e E2E_BASE_URL -e E2E_USERS -e E2E_PASSWORD -e E2E_MIN_USERS -e CI \
	-v "$DIR":/e2e -w /e2e \
	"$PLAYWRIGHT_IMAGE" \
	bash -c 'if [ -f package-lock.json ]; then npm ci --no-audit --no-fund --loglevel=error; else npm install --no-package-lock --no-audit --no-fund --loglevel=error; fi && npx playwright test "$@"' _ "$@"
