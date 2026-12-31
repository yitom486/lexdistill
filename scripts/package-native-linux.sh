#!/usr/bin/env bash
# Package the independent GPUI trial. This does not sign, install or publish it.
set -euo pipefail
export LC_ALL=C
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
binary=${1:?Expected the optimized lexdistill-native executable}
out=${2:?Expected an output directory}
if [[ ! -x "$binary" ]] || ! readelf -h "$binary" | grep -F 'Advanced Micro Devices X86-64' >/dev/null; then
  echo 'Expected an executable Linux x86-64 preview.' >&2
  exit 1
fi
bash "$root/scripts/check-native-linux.sh" "$binary" --no-display | grep -F -- '--prepare-desktop' >/dev/null
desktop="$root/apps/native/linux/com.lexdistill.native.desktop"
desktop-file-validate "$desktop"
version=$(python3 "$root/scripts/gpui_preview.py" version)
test "$(timeout 15 "$binary" --version)" = "lexdistill-native $version"
# Keep the Debian sort marker inside the package. GitHub rewrites ~ in asset names.
deb_version=${version/-preview./~preview.}
dpkg --validate-version "$deb_version"
mkdir -p "$out"
stage=$(mktemp -d "$out/.native-package-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
pkg=lexdistill-native-preview
name="${pkg}_${version}_amd64.deb"
tree="$stage/root"
install -Dm755 "$binary" "$tree/usr/bin/lexdistill-native"
install -Dm644 "$desktop" "$tree/usr/share/applications/${desktop##*/}"
install -Dm644 "$root/LICENSE" "$tree/usr/share/doc/$pkg/copyright"
icons="$root/apps/desktop/src-tauri/icons"
for size in 32 64 128 256 512; do
  case $size in
    256) src=128x128@2x ;;
    512) src=icon ;;
    *) src=${size}x${size} ;;
  esac
  install -Dm644 "$icons/$src.png" "$tree/usr/share/icons/hicolor/${size}x${size}/apps/com.lexdistill.native.png"
done
mkdir "$tree/DEBIAN"
cat > "$tree/DEBIAN/control" <<CONTROL
Package: $pkg
Version: $deb_version
Architecture: amd64
Maintainer: LexDistill
Section: education
Priority: optional
Installed-Size: $(du -sk "$tree/usr" | cut -f1)
Depends: libc6 (>= 2.35), libgcc-s1, libasound2t64 | libasound2, libxcb1, libxkbcommon0, libxkbcommon-x11-0, libx11-xcb1, libfontconfig1, libegl1, libvulkan1
Recommends: fonts-noto-cjk, libgl1-mesa-dri, libegl-mesa0
Description: LexDistill GPUI desktop trial with an independent learning profile
 Run lexdistill-native --check-desktop and --prepare-desktop before first
 launch to try a snapshot. Changes are not synchronized to the original app.
CONTROL
# Jammy rejects --threads-max. Newer dpkg-deb reads the same limit from the environment.
DPKG_DEB_THREADS_MAX=1 dpkg-deb --root-owner-group -Zxz -z6 -Sextreme --build "$tree" "$stage/$name"
test "$(dpkg-deb -f "$stage/$name" Version)" = "$deb_version"
dpkg-deb --extract "$stage/$name" "$stage/verify"
diff -r "$tree/usr" "$stage/verify/usr"
test -x "$stage/verify/usr/bin/lexdistill-native"
mv -fT -- "$stage/$name" "$out/$name"
printf 'Trial package: %s/%s (%s bytes)\n' "$out" "$name" "$(stat -c %s "$out/$name")"
