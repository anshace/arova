#!/bin/sh
# First boot of a new PostgreSQL volume only. Do not run against an existing database.
# The postgres image may source this file: keep flags and positional args inside the subshell.
(
  set -eu
  export LC_ALL=C
  set -- -X -w --set=ON_ERROR_STOP=1 --single-transaction \
    --username "$POSTGRES_USER" --dbname "$POSTGRES_DB"
  for migration in /opt/arova/schema/[0-9][0-9][0-9][0-9]_*.sql; do
    if [ ! -f "$migration" ]; then
      echo "Arova: numbered schema SQL is missing; refusing incomplete bootstrap." >&2
      exit 1
    fi
    set -- "$@" --file "$migration"
  done
  exec psql "$@"
)
