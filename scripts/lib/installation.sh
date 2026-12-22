# Shared by backup.sh and restore.sh. Written for any POSIX shell, so it runs with the shells of
# macOS and of small Linux systems alike.
# shellcheck shell=sh disable=SC2034

DATABASE=pdf_review
DATABASE_USER=pdf_review

note() {
  printf '%s\n' "$*"
}

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

# Compose finds the installation through compose.yaml and .env, which are in the repository root.
# Its progress lines would bury the messages of these scripts; its errors are still shown.
compose() {
  docker compose --progress quiet "$@"
}

require_docker() {
  docker compose version >/dev/null 2>&1 || fail 'Docker with the Compose plugin is needed, and it has to be running.'
}

is_running() {
  running=$(compose ps --status running --services) || fail 'Docker Compose could not read the state of the installation.'
  printf '%s\n' "$running" | grep -qx "$1"
}

start_app() {
  compose up --detach --no-deps --no-recreate --no-build --wait app
}

# Runs a command in a one-off container with the data volume, as the account that owns the files.
# The web server does not have to run for this.
with_data() {
  program=$1
  shift
  compose run --rm --no-deps --no-TTY --entrypoint "$program" app "$@"
}

# Prints the result of one SQL statement. The first argument is the database to connect to.
sql() {
  compose exec --no-TTY --env PGOPTIONS=--client-min-messages=warning db psql --username "$DATABASE_USER" --dbname "$1" \
    --no-psqlrc --quiet --no-align --tuples-only --set ON_ERROR_STOP=1 --command "$2" </dev/null
}

# Linux has sha256sum, macOS has shasum. Both write and read the same format.
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@"
  else
    shasum -a 256 "$@"
  fi
}
