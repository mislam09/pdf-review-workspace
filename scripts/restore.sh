#!/bin/sh
# Puts an archive made by scripts/backup.sh into this installation.
#
#   scripts/restore.sh <archive>             Only into an installation without accounts and documents.
#   scripts/restore.sh --replace <archive>   Deletes the accounts and documents that are there.
#
# The new data is loaded next to the old and takes its place at the end, so an archive that turns
# out to be unusable changes nothing.
set -eu
umask 077
# An exported CDPATH would send cd to other directories.
unset CDPATH

usage() {
  sed -n '2,/^set/s/^# \{0,1\}//p' "$0"
}

replace=false
archive=''
for argument in "$@"; do
  case "$argument" in
    -h | --help) usage; exit 0 ;;
    --replace) replace=true ;;
    -*) usage >&2; exit 1 ;;
    *)
      [ -z "$archive" ] || { usage >&2; exit 1; }
      archive=$argument
      ;;
  esac
done
[ -n "$archive" ] || { usage >&2; exit 1; }

repository=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=scripts/lib/installation.sh
. "$repository/scripts/lib/installation.sh"

[ -f "$archive" ] || fail "$archive does not exist."
archive="$(cd "$(dirname "$archive")" && pwd)/$(basename "$archive")"
cd "$repository"
require_docker

work=$(mktemp -d "${TMPDIR:-/tmp}/pdf-review-restore.XXXXXX")
INCOMING=${DATABASE}_incoming
OUTGOING=${DATABASE}_outgoing
# Decides what there is to clean up and to say when the script ends.
stage=checking

remove_incoming() {
  sql postgres "DROP DATABASE IF EXISTS $INCOMING WITH (FORCE)"
  with_data rm -rf /data/incoming </dev/null
}

finish() {
  status=$?
  begin_cleanup
  remove_data_container
  case "$stage" in
    checking)
      resume_app || status=1
      ;;
    loading)
      note 'Nothing was changed. Removing what was loaded ...'
      remove_incoming || status=1
      resume_app || status=1
      ;;
    replacing)
      complain 'The restore stopped while the data was being exchanged. The web server stays off.'
      echo 'Run the same command again with --replace to finish it.' >&2
      ;;
    replaced)
      complain 'The data was restored, but the application is not running. Run: docker compose up --detach --wait'
      ;;
  esac
  rm -rf "$work" || status=1
  exit "$status"
}
at_exit finish

tar -C "$work" -xf "$archive" manifest.txt SHA256SUMS database.dump files.tar ||
  fail "$archive could not be read as a backup archive."
(cd "$work" && sha256 -c SHA256SUMS >/dev/null) || fail "$archive is damaged: its checksums do not match."

manifest() {
  sed -n "s/^$1=//p" "$work/manifest.txt"
}
[ "$(manifest format)" = 1 ] || fail 'This archive was made by a version of the backup script that this one does not know.'

# The server upgrades an older database when it starts, but does not notice a newer one. The names
# of migrations begin with the time they were written, so the last one in alphabetical order counts.
newest_migration() {
  sort | tail -n 1
}
known=$(find server/src/PdfReviewWorkspace.Api/Persistence/Migrations -name '*.Designer.cs' \
  -exec basename {} .Designer.cs \; | newest_migration)
[ "$(printf '%s\n' "$known" "$(manifest schema)" | newest_migration)" = "$known" ] ||
  fail 'This backup was made by a newer version of the application. Update this installation first.'

# On a new installation this creates the volumes and a database password of its own.
compose up --detach --wait db

count_rows() {
  if [ "$(sql "$DATABASE" "SELECT to_regclass('public.$1') IS NOT NULL")" = t ]; then
    sql "$DATABASE" "SELECT count(*) FROM $1"
  else
    echo 0
  fi
}
accounts=$(count_rows users)
documents=$(count_rows documents)
files=$(with_data sh -c 'ls /data/documents 2>/dev/null | wc -l' </dev/null | tr -d ' ')

note "Backup of $(manifest created): $(manifest accounts) accounts, $(manifest documents) documents."
note "This installation:             $accounts accounts, $documents documents, $files stored PDFs."
if [ "$accounts" != 0 ] || [ "$documents" != 0 ] || [ "$files" != 0 ]; then
  if [ "$replace" = false ]; then
    note 'Nothing was changed. To delete what is here and use the backup instead, run:'
    note "  scripts/restore.sh --replace \"$archive\""
    exit 1
  fi
  note 'The accounts and documents of this installation will be deleted and replaced by the backup.'
fi

stop_app

note 'Loading the backup ...'
stage=loading
remove_incoming
with_data sh -c 'mkdir /data/incoming && tar -C /data/incoming -xf -' <"$work/files.tar"
sql postgres "CREATE DATABASE $INCOMING TEMPLATE template0"
compose exec --no-TTY db pg_restore --username "$DATABASE_USER" --dbname "$INCOMING" --no-owner --exit-on-error \
  <"$work/database.dump"

# Devices remember the number of the last change they have seen. Changes made after the backup are
# gone, and without this their numbers would be given out a second time: a device could then take
# new changes for ones it knows and miss them for good. Continuing from the current time in
# milliseconds is above every number used before, also by an earlier restore of the same backup.
# The gap makes every device load the complete state again.
sql "$INCOMING" "UPDATE documents
  SET latest_sequence = GREATEST(latest_sequence + 1, (extract(epoch FROM clock_timestamp()) * 1000)::bigint)"

# Marks and replies count their own changes, and an unsent change says on which number it is based.
# If that number were given out a second time, the change would replace a text that its author has
# never seen. Seconds since the beginning of 2026 are above every number used before.
for table in annotations replies; do
  sql "$INCOMING" "UPDATE $table
    SET revision = GREATEST(revision + 1, (extract(epoch FROM clock_timestamp() - '2026-01-01Z'::timestamptz))::int)"
done

# Left over if an earlier restore was interrupted during the exchange.
sql postgres "DROP DATABASE IF EXISTS $OUTGOING WITH (FORCE)"

stage=replacing
note 'Replacing the data ...'
# A database can only be renamed while nobody is connected to it.
sql postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$DATABASE'" >/dev/null
sql postgres "BEGIN; ALTER DATABASE $DATABASE RENAME TO $OUTGOING; ALTER DATABASE $INCOMING RENAME TO $DATABASE; COMMIT"
with_data sh -c 'cd /data && rm -rf documents keys && mv incoming/documents incoming/keys . && rmdir incoming' </dev/null
stage=replaced
sql postgres "DROP DATABASE $OUTGOING WITH (FORCE)"

note 'Starting the application ...'
compose up --detach --wait
stage=running
note "Restored $(manifest accounts) accounts and $(manifest documents) documents."
