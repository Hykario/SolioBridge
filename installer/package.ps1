# Run in a PowerShell session with Rust, the x64 GNU target and MinGW on PATH.
# Use an existing static OpenSSL prefix or build the locked vendored source.
param([string]$Distribution = 'dev/work/linux/distribution')
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $root
try {
    $target = Join-Path $root 'dev/work/rust/target'
    $dist = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Distribution)
    $name = 'SolioBridge-Installer.exe'
    $oldFlags = $env:CARGO_ENCODED_RUSTFLAGS
    $oldStatic = $env:OPENSSL_STATIC
    $oldMakeFlags = $env:MAKEFLAGS
    $before = $env:CARGO_TARGET_DIR
    $cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $HOME '.cargo' }
    $env:CARGO_TARGET_DIR = $target
    $env:OPENSSL_STATIC = '1'
    $sysroot = rustc --print sysroot
    if ($LASTEXITCODE -ne 0 -or (rustc -vV) -notcontains 'host: x86_64-pc-windows-gnu') {
        throw 'Use the x86_64-pc-windows-gnu Rust toolchain.'
    }
    $env:CARGO_ENCODED_RUSTFLAGS = @("--remap-path-prefix=$root=.", "--remap-path-prefix=$cargoHome=cargo", "--remap-path-prefix=$sysroot=rust", '-Clink-arg=-Wl,--no-insert-timestamp') -join [char]31
    $options = @('--manifest-path', 'installer/Cargo.toml', '--locked', '--release')
    if (-not $env:OPENSSL_DIR) {
        $options += @('--features', 'vendored-openssl')
        if (-not $env:OPENSSL_NO_VENDOR -or $env:OPENSSL_NO_VENDOR -eq '0') {
            # Check the modules and path convention used by OpenSSL's MinGW
            # Configure before spending minutes compiling the Rust dependencies.
            $perl = if ($env:OPENSSL_SRC_PERL) { $env:OPENSSL_SRC_PERL } elseif ($env:PERL) { $env:PERL } else { 'perl' }
            Get-Command make -CommandType Application -ErrorAction Stop | Out-Null
            & $perl -MIPC::Cmd -MExtUtils::MakeMaker -MPod::Usage -MFile::Spec -e 'exit(File::Spec->rel2abs(q{.}) =~ m|/| ? 0 : 1)'
            if ($LASTEXITCODE -ne 0) { throw 'Use MSYS2 Perl with IPC::Cmd, ExtUtils::MakeMaker and Pod::Usage for MinGW OpenSSL.' }
            # openssl-src forwards Cargo's jobserver only on non-Windows hosts.
            if (-not $oldMakeFlags) {
                $env:MAKEFLAGS = '-j' + [Math]::Min(6, [Environment]::ProcessorCount)
            }
        }
        # The locked OpenSSL 4.1 release uses Windows BCryptGenRandom.
        $env:CARGO_ENCODED_RUSTFLAGS += [string][char]31 + '-Clink-arg=-lbcrypt'
    }
    # Let Cargo schedule both final links together, then run the test binary.
    cargo build @options --bins --tests
    if ($LASTEXITCODE -ne 0) { throw 'Installer build failed.' }
    cargo test @options
    if ($LASTEXITCODE -ne 0) { throw 'Installer tests failed.' }
    $exe = Join-Path $target 'release/soliobridge-installer.exe'
    $metadata = (objdump -p $exe) -join [char]10
    if ($LASTEXITCODE -ne 0 -or $metadata -notmatch 'file format pei-x86-64' -or
        $metadata -notmatch 'Subsystem\s+00000002' -or
        $metadata -notmatch 'Entry: ID: 0x0+3, Value: 0x8' -or
        $metadata -notmatch 'Entry: ID: 0x0+e, Value: 0x8' -or
        $metadata -match 'DLL Name: (libssl|libcrypto|liblzma|libgcc|libwinpthread|libstdc\+\+|python)') {
        throw 'Check the GUI subsystem, icon resources and static library paths.'
    }
    $text = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($exe))
    if ($text.Contains('wsl.exe')) { throw 'Unexpected WSL dependency in the desktop installer.' }
    foreach ($prefix in @($root,$cargoHome,$sysroot,$HOME)) {
        if ($text.Contains($prefix)) { throw 'The packaged file contains a local build path.' }
    }
    [void](New-Item -ItemType Directory -Force -Path $dist)
    $out = Join-Path $dist $name
    Copy-Item -LiteralPath $exe -Destination $out
    $sum = (Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText((Join-Path $dist 'SHA256SUMS'), "$sum  $name" + [char]10, [Text.Encoding]::ASCII)
    Write-Output $out
} finally {
    $env:CARGO_TARGET_DIR = $before
    $env:CARGO_ENCODED_RUSTFLAGS = $oldFlags
    $env:OPENSSL_STATIC = $oldStatic
    $env:MAKEFLAGS = $oldMakeFlags
    Pop-Location
}
