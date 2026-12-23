# Shared by backup.sh and restore.sh. Written for any POSIX shell, so it runs with the shells of
# macOS and of small Linux systems alike.
# shellcheck shell=sh disable=SC2034

DATABASE=pdf_review
DATABASE_USER=pdf_review
# Named, so that it can be found again if its command is interrupted.
DATA_CONTAINER=pdf-review-workspace-data-$$
# The terminal, for messages while the output of a command goes to a file.
exec 3>&1 4>&2

note() {
  printf '%s\n' "$*"
}

complain() {
  printf 'Error: %s\n' "$*" >&2
}

fail() {
  complain "$@"
  exit 1
}

# Runs a function when the script ends, also after an error, Ctrl+C or a closed terminal.
at_exit() {
  # shellcheck disable=SC2064
  trap "$1" EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
}

# Belongs at the beginning of such a function.
begin_cleanup() {
  trap - EXIT
  # A second Ctrl+C must not cut the cleaning up short.
  trap '' HUP INT TERM
  # If the script was interrupted, the redirections of the interrupted command are still in effect.
  exec 1>&3 2>&4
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

restart_app=false

stop_app() {
  if is_running app; then
    restart_app=true
    note 'Stopping the web server ...'
    compose stop app
  fi
}

# Starts the web server again if stop_app stopped it.
resume_app() {
  [ "$restart_app" = true ] || return 0
  note 'Starting the web server again ...'
  # Ctrl+C also reaches Docker Compose, which gives up then. That is worth a second attempt.
  start_app || start_app || {
    complain 'The web server did not start. Run: docker compose up --detach --wait'
    return 1
  }
}

start_app() {
  # Docker finishes stopping a container even if the command that asked for it was interrupted. A
  # start in the meantime would have no effect, so this waits until it has really stopped.
  compose stop app && compose up --detach --no-deps --no-recreate --no-build --wait app
}

# Runs a command in a one-off container with the data volume, as the account that owns the files.
# The web server does not have to run for this.
with_data() {
  program=$1
  shift
  compose run --rm --name "$DATA_CONTAINER" --no-deps --no-TTY --entrypoint "$program" app "$@"
}

# An interrupted with_data can leave its container behind. Usually there is none.
remove_data_container() {
  docker rm --force "$DATA_CONTAINER" >/dev/null 2>&1 || true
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
