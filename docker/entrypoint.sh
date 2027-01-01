#!/bin/sh
set -eu

STATE_DIR="${MASTUR_STATE_DIR:-/var/lib/mastur}"
WEB_ROOT="${MASTUR_WEB_ROOT:-/var/www/html}"
CONFIG_FILE="$STATE_DIR/config.php"

mkdir -p "$STATE_DIR/data"
chown www-data:www-data "$STATE_DIR/data"

if [ ! -s "$CONFIG_FILE" ]; then
    MASTUR_WEB_ROOT="$WEB_ROOT" php /usr/local/lib/mastur/init.php "$CONFIG_FILE"
fi

ln -sf "$CONFIG_FILE" "$WEB_ROOT/config.php"
chown root:www-data "$CONFIG_FILE"
chmod 640 "$CONFIG_FILE"

if [ -f "$STATE_DIR/data/mastur.sqlite" ]; then
    chown -R www-data:www-data "$STATE_DIR/data"
fi

mkdir -p "$WEB_ROOT/uploads"
chown -R www-data:www-data "$WEB_ROOT/uploads"
chmod 775 "$WEB_ROOT/uploads"

exec "$@"
