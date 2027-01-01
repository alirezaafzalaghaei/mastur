#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_ZIP="${ROOT_DIR}/mastur-release.zip"

echo "==> Building frontend..."
(cd "${ROOT_DIR}/frontend" && npm run build)

echo "==> Normalizing file permissions..."
find "${ROOT_DIR}/assets/dist" -type d -exec chmod 755 {} +
find "${ROOT_DIR}/assets/dist" -type f -exec chmod 644 {} +

echo "==> Creating ${OUT_ZIP}..."
rm -f "${OUT_ZIP}"

(
  cd "${ROOT_DIR}"
  zip -r "${OUT_ZIP}" \
    index.php \
    api.php \
    admin.php \
    install.php \
    cleanup.php \
    sw.js \
    LICENSE \
    README.md \
    app \
    lib \
    assets \
    schema.sql \
    schema.sqlite.sql \
    uploads/.htaccess \
    .htaccess \
    -x "*.DS_Store" "*__MACOSX*" "*.map" "assets/fonts/*"
)

echo "==> Done!"
ls -lh "${OUT_ZIP}"
