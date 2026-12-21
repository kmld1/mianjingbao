#!/bin/bash
# Produce a self-contained ad-hoc arm64 disk image. Requires a native Apple Silicon host.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -sm)" == "Darwin arm64" ]]
export RUSTFLAGS="--remap-path-prefix=$HOME=/build --remap-path-prefix=$PWD=/src"
if [[ ${1:-} != --from-app ]]; then
  npm run build:tauri -w apps/desktop -- --bundles app --ci -- --locked
fi
bundle=apps/desktop/src-tauri/target/release/bundle
app="$bundle/macos/面经宝.app"
version=$(node -p 'require("./apps/desktop/package.json").version')
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" == "$version" ]]
[[ "$("$app/Contents/MacOS/mjb-cli" --version)" == "mjb-cli $version" ]]
for binary in "$app/Contents/MacOS/"{mjb-cli,mianjingbao-desktop}; do
  [[ "$(lipo -archs "$binary")" == arm64 ]]
  codesign --verify --strict "$binary"
  if LC_ALL=C grep -aFq "$HOME/" "$binary" || otool -L "$binary" | grep -E '^[[:space:]]+/(Users|opt|usr/local)/'; then
    echo "Development path in $binary" >&2
    exit 1
  fi
done
codesign --verify --deep --strict "$app"
out="${MJB_OUTPUT_DIR:-$PWD/$bundle/dmg}"
mkdir -p "$out"
name="MianJingBao_${version}_macOS_arm64.dmg"
[[ ! -e "$out/$name" && ! -e "$out/SHA256SUMS.txt" ]]
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
ditto "$app" "$stage/面经宝.app"
ln -s /Applications "$stage/Applications"
hdiutil create -volname "面经宝 $version" -srcfolder "$stage" -format UDZO -fs HFS+ "$out/$name"
codesign --sign - "$out/$name"
codesign --verify --strict "$out/$name"
hdiutil verify "$out/$name"
(cd "$out" && shasum -a 256 "$name" | tee SHA256SUMS.txt)
