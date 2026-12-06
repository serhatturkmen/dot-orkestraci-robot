#!/usr/bin/env bash
# Yerel sysroot varsa onu kullanarak Tauri uygulamasını derler.
#   ./scripts/build.sh          → geliştirme derlemesi (debug)
#   ./scripts/build.sh release  → .deb + AppImage
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -f "$HOME/.local/sysroot/env.sh" ]; then
  # shellcheck disable=SC1091
  source "$HOME/.local/sysroot/env.sh"
fi

if ! pkg-config --exists webkit2gtk-4.1; then
  echo "webkit2gtk-4.1 bulunamadı."
  echo "Ya 'sudo apt install libwebkit2gtk-4.1-dev libsoup-3.0-dev libgtk-3-dev' çalıştır"
  echo "ya da sudo'suz kurulum için: ./scripts/setup-local-sysroot.sh"
  exit 1
fi

if [ "${1:-debug}" = "release" ]; then
  npm run build
  exec npm run app:build
fi

exec npm run app
