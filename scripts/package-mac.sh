#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
export MACOSX_DEPLOYMENT_TARGET=12.0
export OPENSSL_DIR="${OPENSSL_DIR:-$(brew --prefix openssl@3)}"
export OPENSSL_STATIC=1
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-5}"
test -f "$OPENSSL_DIR/lib/libcrypto.a"
test "$(uname -m)" = arm64
npm run tauri -- build --ci --bundles app
base="$PWD/src-tauri/target/release/bundle"
app="$base/macos/Nexora.app"
version=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$app/Contents/Info.plist")
bin="$app/Contents/MacOS/nexora"
test -x "$bin"
lipo -verify_arch arm64 "$bin"
otool -L "$bin"
if otool -L "$bin" | grep -Eq '/opt/homebrew/|/usr/local/'; then
  echo '安装包仍依赖 Homebrew' >&2
  exit 1
fi
codesign --verify --strict --deep --verbose=2 "$app"
mkdir -p "$base/dmg"
dmg="$base/dmg/Nexora_${version}_arm64.dmg"
work=$(mktemp -d)
cleanup() {
  if [ -d "$work/mount/Nexora.app" ]; then hdiutil detach "$work/mount" || return; fi
  rm -rf "$work"
}
trap cleanup EXIT
mkdir "$work/image" "$work/mount"
ditto "$app" "$work/image/Nexora.app"
ln -s /Applications "$work/image/Applications"
hdiutil create -volname Nexora -srcfolder "$work/image" -fs HFS+ -format UDZO "$work/Nexora.dmg"
hdiutil verify "$work/Nexora.dmg"
hdiutil attach "$work/Nexora.dmg" -mountpoint "$work/mount" -nobrowse -readonly
codesign --verify --strict --deep "$work/mount/Nexora.app"
test "$(readlink "$work/mount/Applications")" = /Applications
hdiutil detach "$work/mount"
mv "$work/Nexora.dmg" "$dmg"
(cd "$base/dmg"; shasum -a 256 "$(basename "$dmg")" | tee "$(basename "$dmg").sha256")
