#!/usr/bin/env bash
# Run in a disposable x86-64 Debian job with Xvfb. Keep Windows Python separate
# from the Linux interpreter used for downloads and release publishing.
set -euo pipefail

temp=$(mktemp -d)
python_home="$temp/python"
mkdir "$python_home"
(
    cd "$temp"
    for part in core exe lib tcltk; do
        curl --fail --silent --show-error --retry 3 -o "$part.msi" \
            "https://www.python.org/ftp/python/3.13.17/amd64/$part.msi"
    done
    sha256sum --check <<'HASHES'
592af28b25b8142111b3600c82792f778ffb522b12768170a205fb90e40c72e8  core.msi
985e3ce8b3f0a432fdadfa5aacac506635816c5d24a36fd6222b9e390da279d5  exe.msi
7d047ae8b57857e33c3827fe77b052297e61bdab6b3fd4fecd343c3c30e3a8ff  lib.msi
ae3e5f9dd998b36d14655cd3444d0af906c1849c60aee40994eeb1e460a3cabf  tcltk.msi
HASHES
    for part in core exe lib tcltk; do
        msiextract -C "$python_home" "$part.msi" > /dev/null
    done
)
python -m pip install --disable-pip-version-check --no-compile --no-deps \
    --only-binary=:all: --platform win_amd64 --require-hashes \
    --target "$python_home/Lib/site-packages" -r ci/requirements-windows.txt

export WINEDEBUG=-all WINEARCH=win64 WINEPREFIX="$temp/wine"
export WINEDLLOVERRIDES='mscoree,mshtml=' PYTHONUTF8=1
winpy() { /usr/lib/wine/wine64 "$python_home/python.exe" -B "$@"; }

# Require a working display so the desktop test cannot silently skip.
winpy -c 'import tkinter; tkinter.Tk().destroy()'
winpy -m unittest discover -s tests -p 'test_installer*.py'
winpy linux/package_installer.py
