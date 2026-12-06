#!/usr/bin/env bash
# ---------------------------------------------------------------------------
#  sudo gerektirmeyen yerel WebKitGTK/GTK geliştirme ortamı
#
#  Bu makinede libwebkit2gtk-4.1-dev gibi -dev paketleri kurulu değil ve
#  sudo şifresi yok. Bu betik gerekli -dev .deb paketlerini indirip
#  ~/.local/sysroot içine açar; böylece pkg-config ve linker başlıkları
#  oradan bulur. Çalışma zamanı kütüphaneleri zaten sistemde kurulu.
#
#  Kullanım:  ./scripts/setup-local-sysroot.sh
# ---------------------------------------------------------------------------
set -euo pipefail

SYSROOT="${SYSROOT:-$HOME/.local/sysroot}"
DEBS="$SYSROOT/debs"
PKGS=(
  libwebkit2gtk-4.1-dev
  libjavascriptcoregtk-4.1-dev
  libsoup-3.0-dev
  libgtk-3-dev
  krb5-multidev
)

mkdir -p "$DEBS"
cd "$DEBS"

echo "→ bağımlılık listesi çıkarılıyor…"
apt-cache depends --recurse --no-recommends --no-suggests --no-conflicts \
  --no-breaks --no-replaces --no-enhances "${PKGS[@]}" 2>/dev/null \
  | grep -E '^[a-zA-Z0-9]' | sort -u \
  | grep -E -- '-dev$|-dev-|-multidev$' \
  | grep -v ':i386' | grep -v '^gir1.2' > list.txt

echo "→ $(wc -l < list.txt) paket indiriliyor…"
# shellcheck disable=SC2046
apt-get download $(cat list.txt)

echo "→ paketler açılıyor…"
for f in ./*.deb; do dpkg -x "$f" "$SYSROOT"; done

echo "→ kırık .so bağlantıları sistemdeki gerçek kütüphanelere yönlendiriliyor…"
while IFS= read -r link; do
  base=$(basename "$link")
  found=$(ls /usr/lib/x86_64-linux-gnu/"${base}".* /lib/x86_64-linux-gnu/"${base}".* 2>/dev/null | head -1 || true)
  [ -n "$found" ] && ln -sfn "$found" "$link"
done < <(find "$SYSROOT/usr/lib" -maxdepth 3 -name '*.so' -xtype l || true)

cat > "$SYSROOT/env.sh" <<'EOF'
export SYSROOT="$HOME/.local/sysroot"
export PKG_CONFIG_PATH="$SYSROOT/usr/lib/x86_64-linux-gnu/pkgconfig:$SYSROOT/usr/share/pkgconfig"
export PKG_CONFIG_SYSROOT_DIR="$SYSROOT"
export LIBRARY_PATH="$SYSROOT/usr/lib/x86_64-linux-gnu${LIBRARY_PATH:+:$LIBRARY_PATH}"
export PATH="$HOME/.cargo/bin:$PATH"
EOF

echo
echo "✔ Hazır. Derlemeden önce:"
echo "    source $SYSROOT/env.sh"
echo
source "$SYSROOT/env.sh"
pkg-config --modversion webkit2gtk-4.1 gtk+-3.0 libsoup-3.0
