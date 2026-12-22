#!/bin/sh
# Saves accounts, shared documents and their review data, uploaded PDFs and the keys that keep
# people signed in, all in one archive.
#
#   scripts/backup.sh [directory]     The default directory is backups/ in the repository.
#
# The web server is stopped while the data is copied, so that no document can be added or deleted
# between the copy of the database and the copy of the files. If it was running, it is started again
# afterwards, also after an error or Ctrl+C.
set -eu
# The archive contains private documents and session keys.
umask 077
# An exported CDPATH would send cd to other directories.
unset CDPATH

usage() {
  sed -n '2,/^set/s/^# \{0,1\}//p' "$0"
}

case "${1:-}" in
  -h | --help) usage; exit 0 ;;
  -*) usage >&2; exit 1 ;;
esac
[ $# -le 1 ] || { usage >&2; exit 1; }

repository=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=scripts/lib/installation.sh
. "$repository/scripts/lib/installation.sh"

directory=${1:-"$repository/backups"}
mkdir -p "$directory"
directory=$(cd "$directory" && pwd)
cd "$repository"

require_docker
is_running db || fail 'The database is not running. Start the installation first: docker compose up --detach --wait'

created=$(date -u +%Y-%m-%dT%H:%M:%SZ)
archive="$directory/pdf-review-workspace-$(printf '%s' "$created" | tr -d ':-').tar"
[ ! -e "$archive" ] || fail "$archive already exists."

# In the target directory, because the finished archive is then only renamed.
work=$(mktemp -d "$directory/.unfinished.XXXXXX")

finish() {
  status=$?
  begin_cleanup
  remove_data_container
  resume_app || status=1
  rm -rf "$work" || status=1
  [ -e "$archive" ] || complain 'The backup was not finished, and no archive was written.'
  exit "$status"
}
at_exit finish

stop_app

note 'Copying the database ...'
compose exec --no-TTY db pg_dump --username "$DATABASE_USER" --dbname "$DATABASE" --format custom \
  >"$work/database.dump" </dev/null
schema=$(sql "$DATABASE" 'SELECT max("MigrationId") FROM schema_migrations')
accounts=$(sql "$DATABASE" 'SELECT count(*) FROM users')
documents=$(sql "$DATABASE" 'SELECT count(*) FROM documents')

note 'Copying uploaded PDFs and keys ...'
with_data tar -C /data -cf - documents keys >"$work/files.tar" </dev/null

# Somebody else, or a second backup, can have started it.
if is_running app; then
  fail 'The web server was started while the data was being copied. Run the backup again.'
fi

# The database knows the checksum of every PDF, so a missing or damaged file is noticed now and
# not on the day the backup is needed.
damaged=false
if [ "$documents" -gt 0 ]; then
  sql "$DATABASE" "SELECT sha256 || '  /data/documents/' || id || '.pdf' FROM documents ORDER BY id" >"$work/expected"
  with_data sha256sum -c - <"$work/expected" >"$work/checked" 2>&1 || damaged=true
fi

cat >"$work/manifest.txt" <<MANIFEST
format=1
created=$created
schema=$schema
accounts=$accounts
documents=$documents
MANIFEST
(cd "$work" && sha256 manifest.txt database.dump files.tar >SHA256SUMS)
tar -C "$work" -cf "$work/archive.tar" manifest.txt SHA256SUMS database.dump files.tar
mv "$work/archive.tar" "$archive"

note "Saved $accounts accounts and $documents documents in $archive"
note 'Keep it private: it contains the uploaded PDFs, all comments and the keys that protect sessions.'
if [ "$damaged" = true ]; then
  complain 'The archive is complete, but these stored PDFs are missing or do not match the database:'
  grep -v ': OK$' "$work/checked" >&2 || true
  exit 1
fi
