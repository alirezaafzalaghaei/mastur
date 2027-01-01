#!/bin/sh
set -eu

SECRETS_DIR="${MASTUR_SECRETS_DIR:-/run/mastur}"
mkdir -p "$SECRETS_DIR"

make_secret() {
    file="$1"
    if [ ! -s "$file" ]; then
        od -An -N24 -tx1 /dev/urandom | tr -d ' \n' > "$file"
        chmod 644 "$file"
    fi
}

make_secret "$SECRETS_DIR/db_password"
make_secret "$SECRETS_DIR/root_password"
chmod 755 "$SECRETS_DIR"

export MYSQL_DATABASE="${MYSQL_DATABASE:-mastur}"
export MYSQL_USER="${MYSQL_USER:-mastur}"
export MYSQL_PASSWORD="$(cat "$SECRETS_DIR/db_password")"
export MYSQL_ROOT_PASSWORD="$(cat "$SECRETS_DIR/root_password")"

exec docker-entrypoint.sh mariadbd
