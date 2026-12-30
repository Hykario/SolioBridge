#!/usr/bin/env bash
# Build on the target OS. Requires rustup, a C toolchain, Make and Perl.
set -euo pipefail
cd "$(dirname "$0")/.."
dist=${1:-dev/work/linux/distribution}
mkdir -p "$dist"
target=${CARGO_TARGET_DIR:-installer/target}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
bin=soliobridge-installer
name=SolioBridge-Installer
build=(cargo build --manifest-path installer/Cargo.toml --release --locked --features vendored-openssl)
unset OPENSSL_DIR OPENSSL_NO_VENDOR
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    "${build[@]}"
    install -m 755 "$target/release/$bin" "$work/$name"
    "$work/$name" --check
    file=$name-linux-x64.tar.gz
    tar -C "$work" --owner=0 --group=0 -czf "$dist/$file" "$name"
    (cd "$dist" && sha256sum "$file" > "$file.sha256")
    ;;
  Darwin-arm64|Darwin-x86_64)
    export MACOSX_DEPLOYMENT_TARGET=11.0
    arm=aarch64-apple-darwin
    intel=x86_64-apple-darwin
    "${build[@]}" --target "$arm" --target "$intel"
    app="$work/SolioBridge Installer.app"
    exe="$app/Contents/MacOS/$name"
    mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$work/App.iconset"
    lipo -create "$target/$arm/release/$bin" "$target/$intel/release/$bin" -output "$exe"
    lipo -verify_arch arm64 x86_64 "$exe"
    version=$(awk -F '"' '/^version = /{print $2; exit}' installer/Cargo.toml)
    cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>SolioBridge Installer</string>
<key>CFBundleExecutable</key><string>$name</string>
<key>CFBundleIdentifier</key><string>org.soliobridge.installer</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>App.icns</string>
<key>CFBundleVersion</key><string>$version</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>$MACOSX_DEPLOYMENT_TARGET</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSLocalNetworkUsageDescription</key><string>Connect to your bridge over Ethernet for backup, testing and recovery.</string>
</dict></plist>
PLIST
    plutil -lint "$app/Contents/Info.plist"
    for size in 16 32 128 256 512; do
      for scale in 1 2; do
        px=$((size * scale))
        suffix=
        if [ "$scale" = 2 ]; then suffix=@2x; fi
        sips -z "$px" "$px" docs/assets/soliobridge.png --out "$work/App.iconset/icon_${size}x$size$suffix.png" >/dev/null
      done
    done
    iconutil -c icns "$work/App.iconset" -o "$app/Contents/Resources/App.icns"
    codesign --force --sign - "$app"
    codesign --verify --strict "$app"
    "$exe" --check
    file=$name-macos-universal.zip
    ditto -c -k --keepParent "$app" "$dist/$file"
    (cd "$dist" && shasum -a 256 "$file" > "$file.sha256")
    ;;
  *) echo "Use x86-64 Linux or macOS with Apple silicon or Intel." >&2; exit 1 ;;
esac
echo "$dist/$file"
