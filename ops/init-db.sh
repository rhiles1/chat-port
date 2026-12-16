#!/bin/sh
set -eu

# Share a random credential only with the API via its read-only config tree.
secret="$POSTGRES_PASSWORD_FILE"
if [ ! -s "$secret" ]; then
  if [ -s "$PGDATA/PG_VERSION" ]; then
    echo 'Missing db-auth file for existing db-data. Restore the matching volume.' >&2
    exit 1
  fi
  password="$(head -c 36 /dev/urandom | base64)"
  [ "${#password}" -eq 48 ]
  printf %s "$password" > "$secret.tmp"
  chmod 0444 "$secret.tmp"
  mv "$secret.tmp" "$secret"
  unset password
fi
exec docker-entrypoint.sh postgres
