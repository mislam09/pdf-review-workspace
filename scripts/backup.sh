#!/bin/sh
# Saves accounts, shared documents and their review data, uploaded PDFs and the keys that keep
# people signed in, all in one archive.
#
#   scripts/backup.sh [directory]     The default directory is backups/ in the repository.
#
# The web server is stopped while the data is copied, so that no document can be added or deleted
# between the copy of the database and the copy of the files. It is started again in every case.
set -eu
# The archive contains private documents and session keys.
umask 077

case "${1:-}" in
  -h | --help)
    sed -n '2,/^set/s/^# \{0,1\}//p' "$0"
    exit 0
    ;;
esac
[ $# -le 1 ] || { echo 'Usage: scripts/backup.sh [directory]' >&2; exit 1; }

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
restart_app=false

finish() {
  status=$?
  trap - EXIT
  rm -rf "$work"
  if [ "$restart_app" = true ]; then
    note 'Starting the web server ...'
    start_app || { echo 'Error: The web server did not start again. Run: docker compose up --detach --wait' >&2; status=1; }
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if is_running app; then
  note 'Stopping the web server ...'
  restart_app=true
  compose stop app
fi

note 'Copying the database ...'
compose exec --no-TTY db pg_dump --username "$DATABASE_USER" --dbname "$DATABASE" --format custom \
  >"$work/database.dump" </dev/null
schema=$(sql "$DATABASE" 'SELECT max("MigrationId") FROM schema_migrations')
accounts=$(sql "$DATABASE" 'SELECT count(*) FROM users')
documents=$(sql "$DATABASE" 'SELECT count(*) FROM documents')

note 'Copying uploaded PDFs and keys ...'
with_data tar -C /data -cf - documents keys >"$work/files.tar" </dev/null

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
  echo 'Error: The archive is complete, but these stored PDFs are missing or do not match the database:' >&2
  grep -v ': OK$' "$work/checked" >&2 || true
  exit 1
fi
