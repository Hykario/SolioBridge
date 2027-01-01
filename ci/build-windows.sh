#!/usr/bin/env bash
# Run from the checkout root in the disposable x86-64 Linux job.
set -euo pipefail
export LC_ALL=C.UTF-8
target=x86_64-pc-windows-gnu
dist=dev/work/linux/distribution
name=SolioBridge-Installer.exe
export CARGO_TARGET_DIR="$PWD/dev/work/rust/target"
SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-$(git log -1 --format=%ct)}
export SOURCE_DATE_EPOCH

(cd firmware && sha256sum --check SHA256SUMS)
rustup component add rustfmt clippy
cargo fmt --manifest-path installer/Cargo.toml --check
rustup target add "$target"
cargo fetch --locked --manifest-path installer/Cargo.toml
python3 -B installer/tools/installer_notices.py --check
export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=x86_64-w64-mingw32-gcc
export CC_x86_64_pc_windows_gnu=x86_64-w64-mingw32-gcc
export AR_x86_64_pc_windows_gnu=x86_64-w64-mingw32-ar
export WINDRES=x86_64-w64-mingw32-windres
export X86_64_PC_WINDOWS_GNU_OPENSSL_STATIC=1

# Remove checkout and compiler paths from Rust source locations. OpenSSL 4.1
# uses BCryptGenRandom on Windows, so link the Windows bcrypt import library.
prefixes=("$PWD" "${CARGO_HOME:-$HOME/.cargo}" "$(rustc --print sysroot)")
flags=("-Clink-arg=-Wl,--no-insert-timestamp" "-Clink-arg=-lbcrypt")
for prefix in "${prefixes[@]}"; do
    flags+=("--remap-path-prefix=$prefix=.")
done
printf -v encoded '%s\x1f' "${flags[@]}"
export CARGO_ENCODED_RUSTFLAGS="${encoded%$'\x1f'}"

args=(--release --locked --target "$target" --manifest-path installer/Cargo.toml --features vendored-openssl)
cargo clippy "${args[@]}" --all-targets -- -D warnings
cargo build "${args[@]}" --bins --tests

# Test the same target, including the TLS handshake, with a fresh Wine profile.
export WINEDEBUG=-all WINEARCH=win64 WINEDLLOVERRIDES='mscoree,mshtml='
WINEPREFIX=$(mktemp -d)
export WINEPREFIX
export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUNNER=/usr/lib/wine/wine64
cargo test "${args[@]}"

exe="$CARGO_TARGET_DIR/$target/release/soliobridge-installer.exe"
metadata=$(x86_64-w64-mingw32-objdump -p "$exe")
grep -q 'file format pei-x86-64' <<<"$metadata"
grep -Eq '^Subsystem[[:space:]]+00000002[[:space:]]' <<<"$metadata"
# RT_ICON and RT_GROUP_ICON must both survive linking and stripping.
for resource in 3 e; do
    grep -Eiq "Entry: ID: 0x0+$resource, Value: 0x8" <<<"$metadata"
done
if grep -Eiq 'DLL Name: (libssl|libcrypto|liblzma|libgcc|libwinpthread|libstdc\+\+|python)' <<<"$metadata" ||
   grep -aFq 'wsl.exe' "$exe"; then
    echo "Unexpected external runtime in the Windows installer." >&2
    exit 1
fi
for prefix in "${prefixes[@]}"; do
    if grep -aFq -- "$prefix/" "$exe"; then
        echo "Build path found in the Windows installer." >&2
        exit 1
    fi
done

mkdir -p "$dist"
install -m 755 "$exe" "$dist/$name"
(cd "$dist" && sha256sum "$name" > SHA256SUMS)
