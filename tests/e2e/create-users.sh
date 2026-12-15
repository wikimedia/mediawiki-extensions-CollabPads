#!/usr/bin/env bash
# Creates (or resets) the E2E test users in a local BlueSpice Galaxy stack.
#
# Usage: tests/e2e/create-users.sh [-c TASK_CONTAINER] [-u URL] [-n NAME1,NAME2,...]
#   TASK_CONTAINER  the wiki-task container of the stack (default: bluespice-wiki-task)
#   URL             the wiki base URL, stored for run-e2e.sh (default: https://mydev.localhost/w)
#
# Users are named "${E2E_USER_PREFIX}1" .. "${E2E_USER_PREFIX}${E2E_USERS}" (default
# CollabE2E1 .. CollabE2E5) and get the role group wiki_w_editor. One random password is
# generated for all of them and stored in tests/e2e/.env (git-ignored); it is never printed.
# Existing users get the new password. Wikis with a user limit (BlueSpice license) may refuse
# to create new users; then pass existing test accounts with -n, which resets their passwords.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
CONTAINER="bluespice-wiki-task"
names=""

while [ $# -gt 0 ]; do
	case "$1" in
		-c) CONTAINER="$2"; shift 2 ;;
		-u) E2E_BASE_URL="$2"; shift 2 ;;
		-n) names="$2"; shift 2 ;;
		*) echo "Unknown argument $1" >&2; exit 1 ;;
	esac
done

E2E_BASE_URL="${E2E_BASE_URL:-https://mydev.localhost/w}"
E2E_USER_PREFIX="${E2E_USER_PREFIX:-CollabE2E}"
E2E_USERS="${E2E_USER_COUNT:-5}"
E2E_GROUPS="${E2E_GROUPS:-wiki_w_editor}"
if [ -z "${E2E_PASSWORD:-}" ]; then
	E2E_PASSWORD="$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)"
fi

umask 077
names="${names:-}"
[ -n "$names" ] || for i in $(seq 1 "$E2E_USERS"); do
	names="$names${names:+,}$E2E_USER_PREFIX$i"
done
cat > "$DIR/.env" <<ENV
E2E_BASE_URL=$E2E_BASE_URL
E2E_USERS=$names
E2E_PASSWORD=$E2E_PASSWORD
ENV

export E2E_PASSWORD E2E_GROUPS
for name in ${names//,/ }; do
	# The password is expanded inside the container, so it is not in the host's process list
	docker exec -e E2E_PASSWORD -e E2E_NAME="$name" -e E2E_GROUPS -w /app/bluespice/w "$CONTAINER" \
		bash -c 'php maintenance/run.php createAndPromote --wiki w --force --custom-groups="$E2E_GROUPS" "$E2E_NAME" "$E2E_PASSWORD"' \
		> /dev/null
	# Skip the welcome dialog of "Edit together" mode (userOptions works on user ID ranges)
	id="$(docker exec -e E2E_NAME="$name" -w /app/bluespice/w "$CONTAINER" bash -c \
		'echo "echo \"ID=\" . MediaWiki\\MediaWikiServices::getInstance()->getUserIdentityLookup()->getUserIdentityByName( getenv( \"E2E_NAME\" ) )->getId();" | php maintenance/run.php eval --wiki w 2>/dev/null' \
		| sed -n 's/^ID=\([0-9]*\).*/\1/p')"
	docker exec -w /app/bluespice/w "$CONTAINER" php maintenance/run.php userOptions --wiki w --nowarn \
		--fromuserid "$id" --touserid "$id" --old 0 --old-is-default --new 1 \
		collabPads-startSessionDialog-dontShowAgain > /dev/null
	echo "User $name (id $id) ready"
done
